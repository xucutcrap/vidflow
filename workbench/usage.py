"""Local production ledger. Only whitelisted metadata crosses the model boundary."""
from collections import defaultdict
from contextlib import contextmanager
from contextvars import ContextVar, copy_context
from decimal import Decimal, InvalidOperation
from functools import wraps
import json
import logging
import sqlite3
from threading import RLock
import time
import weakref
from urllib.parse import urlsplit
from uuid import uuid4

_current = ContextVar("workbench_usage", default={})
RETRIES = {"auto", "manual"}
UNITS = {"tokens": ("input", "output", "cacheRead", "cacheWrite"),
         "characters": ("characters",), "seconds": ("seconds",),
         "images": ("images",), "calls": ("calls",)}
DIVISORS = {"tokens": 1000000, "characters": 10000, "seconds": 1, "images": 1, "calls": 1}


def now():
    return time.time_ns() // 1000000


def provider_name(value):
    value = str(value or "")
    return (urlsplit(value).hostname if "://" in value else value) or "default"


@contextmanager
def scope(**fields):
    token = _current.set({**_current.get(), **fields})
    try:
        yield
    finally:
        _current.reset(token)


def submit(pool, fn, *args, **kwargs):
    return pool.submit(copy_context().run, fn, *args, **kwargs)


def active():
    return bool(_current.get().get("ledger"))


def bounded_number(value):
    try:
        number = Decimal(str(value))
        if number.is_finite() and 0 <= number <= 10**12 and number.as_tuple().exponent >= -16:
            return number
    except (InvalidOperation, ValueError):
        pass
    raise ValueError("请填写非负的有效单价或金额。")


def token_usage(raw):
    """Pi reports uncached input. OpenAI includes cached tokens in input."""
    if not isinstance(raw, dict):
        return {}
    incoming = raw.get("input", raw.get("input_tokens", raw.get("prompt_tokens")))
    outgoing = raw.get("output", raw.get("output_tokens", raw.get("completion_tokens")))
    details = raw.get("input_tokens_details") or raw.get("prompt_tokens_details") or {}
    if not isinstance(details, dict):
        details = {}
    read = raw.get("cacheRead", raw.get("cache_read_input_tokens", details.get("cached_tokens", 0)))
    write = raw.get("cacheWrite", raw.get("cache_creation_input_tokens", 0))
    if not all(type(x) is int and x >= 0 for x in (incoming, outgoing, read, write)):
        return {}
    if "cached_tokens" in details and "input" not in raw:
        incoming = max(0, incoming - read)
    return dict(input=incoming, output=outgoing, cacheRead=read, cacheWrite=write)


def response(row, payload):
    if not row or not isinstance(payload, dict):
        return
    raw = payload.get("usage") or {}
    if not isinstance(raw, dict):
        raw = {}
    row["units"].update(token_usage(raw))
    for key, unit in (("characters", "characters"), ("duration", "seconds"), ("audio_duration", "seconds")):
        if type(raw.get(key)) in (int, float) and 0 <= raw[key] < 10**12:
            row["units"][unit] = raw[key]
    request_id = payload.get("request_id") or payload.get("id")
    if isinstance(request_id, str):
        row["requestId"] = request_id[:160]
    if isinstance(payload.get("model"), str):
        row["actualModel"] = payload["model"][:160]
    # Never treat the SDK's catalog cost (often zero) as a settled charge.
    currency = payload.get("currency")
    if currency in ("CNY", "USD") and "billed_amount" in payload:
        try:
            row.update(currency=currency, amount=str(bounded_number(payload["billed_amount"])), pricing="confirmed")
        except ValueError:
            pass


def estimate(row, rate):
    if row.get("pricing") == "confirmed":
        return
    row["pricing"] = "unknown"
    if not rate:
        return
    row["rate"] = rate
    units = row["units"]
    keys = UNITS[rate["unit"]]
    if any(k not in units or (units[k] and k not in rate["prices"]) for k in keys):
        return
    if rate["unit"] == "tokens" and not any(units[k] for k in keys):
        return
    if rate["unit"] != "tokens" and not row.get("received"):
        return
    total = sum(Decimal(str(units[k])) * Decimal(rate["prices"].get(k, "0")) for k in keys)
    row.update(amount=str(total / DIVISORS[rate["unit"]]), currency=rate["currency"], pricing="estimated")


def span_ms(rows, stamp):
    last = total = 0
    for a, b in sorted((r["start"], r.get("end", stamp)) for r in rows if r.get("status") != "interrupted"):
        total += max(0, b - max(last, a))
        last = max(last, b)
    return total


def money(rows):
    totals = defaultdict(lambda: defaultdict(Decimal))
    unknown = 0
    for r in rows:
        if r["kind"] != "call":
            continue
        if "amount" not in r:
            unknown += 1
        else:
            totals[r["currency"]][r["pricing"]] += Decimal(r["amount"])
    return {"legacy": any(r.get("legacy") for r in rows),
            "amounts": {c: {k: str(v) for k, v in values.items()} for c, values in totals.items()},
            "unknown": unknown}


def aggregate(rows, stamp):
    work = [r for r in rows if r["kind"] != "state" or r["label"] == "running"]
    calls = [r for r in rows if r["kind"] == "call"]
    retry = [r for r in work if r["reason"] in RETRIES]
    redo = [r for r in work if r["reason"] == "redo"]
    units = defaultdict(float)
    for r in calls:
        for k, v in (r.get("units") or {}).items():
            if k != "calls" and isinstance(v, (int, float)) and v > 0:
                units[k] += v
    models = sorted({r["model"] for r in calls if r.get("model")})
    stages = sorted({r["stage"] for r in rows if r.get("stage")})
    last_time = max((r.get("end") or r["start"] for r in rows), default=None)
    return {**money(rows), "calls": len(calls),
            "tokenCalls": sum(any(k in (r.get("units") or {}) for k in ("input", "output", "cacheRead", "cacheWrite", "totalTokens")) for r in calls),
            "failedCalls": sum(r.get("status") == "failed" for r in calls),
            "units": {k: int(v) if v == int(v) else round(v, 2) for k, v in units.items()},
            "modelList": models, "stageList": stages, "lastTime": last_time,
            "processing": span_ms(work, stamp), "retry": money(retry), "retryMs": span_ms(retry, stamp),
            "retries": len({r.get("retryId") or r["id"] for r in retry if r["kind"] != "delay"}),
            "retryCalls": sum(r["kind"] == "call" for r in retry),
            "backoff": span_ms([r for r in retry if r["kind"] == "delay"], stamp),
            "redo": money(redo), "redoMs": span_ms(redo, stamp),
            "failed": money([r for r in rows if r["status"] == "failed"])}


def groups(rows, field, stamp):
    by = defaultdict(list)
    for row in rows:
        if row.get(field) is not None:
            by[row[field]].append(row)
    return {k: {**aggregate(v, stamp), "elapsed": span_ms([r for r in v if r["kind"] == "state"], stamp)}
            for k, v in by.items()}


def summary(rows, stamp, detail=False):
    result = aggregate(rows, stamp)
    states = [r for r in rows if r["kind"] == "state"]
    result["elapsed"] = span_ms(states + [r for r in rows if r["stage"] == "cover"], stamp)
    result["partial"] = any(r.get("partial") or r["status"] == "interrupted" for r in rows)
    exports = [r for r in states if r.get("outcome") == "completed" and r["stage"] == "final"]
    analyses = [r for r in states if r["stage"] == "analysis"]
    if analyses:
        last = analyses[-1]
        batch = [r for r in rows if r.get("batch") == last.get("batch")]
        result["latest"] = {**money(batch), "elapsed": span_ms([r for r in batch if r["kind"] == "state"], stamp)}
    if exports:
        last = exports[-1]
        result["afterExport"] = money([r for r in rows if r["seq"] > last.get("closedSeq", last["seq"])])
    if detail:
        result["phases"] = groups([r for r in rows if r.get("phase") and
                                  (r["kind"] != "state" or r["label"] == "running")], "phase", stamp)
        result["stages"] = groups(rows, "stage", stamp)
        result["states"] = {k: span_ms([r for r in states if r["label"] == k], stamp) for k in {r["label"] for r in states}}
        result["shots"] = groups(rows, "shot", stamp)
        result["exports"] = []
        previous = -1
        for export in exports:
            end = export["end"]
            before = [r for r in rows if r["start"] <= end and r["seq"] <= export.get("closedSeq", 10**18)]
            result["exports"].append({**money(before), "end": end,
                "processing": span_ms([r for r in before if r["kind"] != "state" or r["label"] == "running"], end),
                "elapsed": span_ms([r for r in before if r["kind"] == "state"], end),
                "increment": money([r for r in before if r["seq"] > previous]),
                "duration": export.get("duration")})
            previous = export.get("closedSeq", export["seq"])
        result["batches"] = groups(rows, "batch", stamp)
        for row in states:
            if row.get("batch") and row["label"] == "queued":
                result["batches"][row["batch"]]["start"] = row["start"]
    return result


class Ledger:
    def __init__(self, root, category):
        self.category = category
        self.lock = RLock()
        self.incomplete = False
        folder = root.parent if root.name in ("jobs", "douyin") else root
        self.path = folder / "usage.sqlite3"
        self.open = {}
        self.cache = {}
        self._db = None
        if self.path.exists():
            self._initialize()

    @property
    def db(self):
        with self.lock:
            if self._db is None:
                self._initialize()
            return self._db

    def _initialize(self):
        self._db = sqlite3.connect(self.path, check_same_thread=False, timeout=5)
        self._closer = weakref.finalize(self, self._db.close)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS events (
              seq INTEGER PRIMARY KEY, id TEXT UNIQUE, category TEXT, owner TEXT, start INTEGER, data TEXT);
            CREATE INDEX IF NOT EXISTS owner_time ON events(category,owner,start);
            CREATE INDEX IF NOT EXISTS event_time ON events(start);
            CREATE TABLE IF NOT EXISTS rates (
              version INTEGER PRIMARY KEY, provider TEXT, model TEXT, effective INTEGER, data TEXT);
            CREATE TABLE IF NOT EXISTS corrections (id TEXT, changed INTEGER, previous TEXT);
        """)
        with self.lock, self.db:
            for row in self.rows(where="category=? AND json_extract(data,'$.end') IS NULL", params=(self.category,)):
                if row["kind"] == "state" and row["label"] in ("review", "paused", "failed", "queued"):
                    self.open[(row["owner"], row.get("channel"))] = row
                else:
                    self.finish(row, "interrupted", row["start"])

    def close(self):
        with self.lock:
            if self._db is not None:
                self._closer()
                self._db = None

    def rows(self, where="1", params=()):
        with self.lock:
            return [{**json.loads(data), "seq": seq} for seq, data in self.db.execute(
                f"SELECT seq,data FROM events WHERE {where} ORDER BY start,seq", params)]

    def save(self, row):
        with self.lock, self.db:
            self.cache.pop(row["owner"], None)
            self.db.execute("""INSERT INTO events(id,category,owner,start,data) VALUES(?,?,?,?,?)
                ON CONFLICT(id) DO UPDATE SET data=excluded.data""",
                (row["id"], row["category"], row["owner"], row["start"], json.dumps(row)))

    def finish(self, row, status="ok", end=None):
        row.update(status=status, end=max(row["start"], now() if end is None else end))
        if row["kind"] == "call":
            estimate(row, self.rate(row))
        self.save(row)

    def purge(self, owner):
        with self.lock, self.db:
            self.cache.pop(owner, None)
            for key in [k for k in self.open if k[0] == owner]:
                self.open.pop(key, None)
            self.db.execute(
                "DELETE FROM corrections WHERE id IN (SELECT id FROM events WHERE category=? AND owner=?)",
                (self.category, owner),
            )
            self.db.execute("DELETE FROM events WHERE category=? AND owner=?", (self.category, owner))

    def import_download(self, item):
        start, end = item.get("createdAt"), item.get("finishedAt")
        if type(start) is not int or type(end) is not int or end < start:
            return
        if self.db.execute("SELECT 1 FROM events WHERE category='reference' AND owner=? LIMIT 1",
                           (item["id"],)).fetchone():
            return
        self.save(dict(id=uuid4().hex, category=self.category, owner=item["id"], kind="state", label="unclassified",
                       phase="", stage="download", start=start, end=end, status="ok", reason="legacy",
                       partial=True, legacy=True, outcome=item.get("status")))

    def import_history(self, job):
        """Import known historical times once, without claiming call or retry details."""
        if job.get("usageFromStart") or not job.get("stageHistory"):
            return
        owner = job["id"]
        if self.db.execute("SELECT 1 FROM events WHERE owner=? AND category='job' LIMIT 1", (owner,)).fetchone():
            return
        history = [r for r in job["stageHistory"] if isinstance(r, dict)
                   and type(r.get("startedAt")) is int and type(r.get("endedAt")) is int
                   and isinstance(r.get("stage"), str) and r["endedAt"] >= r["startedAt"]]
        if not history:
            return
        history.sort(key=lambda r: r["startedAt"])
        cursor = job.get("createdAt") or history[0]["startedAt"]
        inserts = []

        def add(stage, label, start, end, outcome=None):
            uid = uuid4().hex
            record = dict(id=uid, category="job", owner=owner, kind="state", label=label, phase="",
                          stage=stage, start=start, end=end, status="ok", reason="legacy", legacy=True,
                          partial=True, outcome=outcome)
            inserts.append((uid, owner, start, json.dumps(record)))

        for entry in history:
            stage = entry["stage"]
            if cursor < entry["startedAt"]:
                add(stage, "unclassified", cursor, entry["startedAt"])
            done = entry is history[-1] and stage == "final" and job.get("status") == "completed"
            add(stage, "running", entry["startedAt"], entry["endedAt"], "completed" if done else None)
            cursor = entry["endedAt"]
        with self.lock, self.db:
            self.db.executemany("INSERT INTO events(id,category,owner,start,data) VALUES(?,'job',?,?,?)", inserts)
        if job.get("status") in ("review", "paused", "queued"):
            self.transition(owner, job["stage"], job["status"], phase(job), legacy=True, stamp=cursor)

    def transition(self, owner, stage, label, phase="", *, channel=None, cause="first", batch=None,
                   duration=None, legacy=False, stamp=None):
        """Only state boundaries are persisted. Progress saves do not create attempts."""
        stamp = now() if stamp is None else stamp
        key = (owner, channel)
        with self.lock:
            old = self.open.get(key)
            if old:
                if (old["stage"], old["label"], old["phase"]) == (stage, label, phase):
                    return
                old.update(outcome=label)
                if label == "completed" and stage == "final":
                    old["closedSeq"] = self.db.execute("SELECT max(seq) FROM events").fetchone()[0]
                    old["duration"] = duration
                self.finish(old, "failed" if label == "failed" else "cancelled" if label == "cancelled" else "ok", stamp)
                self.open.pop(key)
            if not old and not channel and label in ("queued", "review"):
                prior = self.db.execute("SELECT data FROM events WHERE owner=? AND category=? "
                                        "AND json_extract(data,'$.kind')='state' ORDER BY seq DESC LIMIT 1",
                                        (owner, self.category)).fetchone()
                previous = json.loads(prior[0]) if prior else {}
                if previous.get("outcome") in ("failed", "cancelled") and previous.get("end", stamp) < stamp:
                    self.save(dict(id=uuid4().hex, category=self.category, owner=owner, kind="state",
                                   label="waiting", phase="", stage=previous["stage"], start=previous["end"],
                                   end=stamp, status="ok", reason="first"))
            if label in ("completed", "cancelled", "failed"):
                return
            row = dict(id=uuid4().hex, category=self.category, owner=owner, kind="state", label=label,
                       stage=stage, phase=phase, start=stamp, status="running", reason=cause if label == "running" else "first",
                       channel=channel, partial=legacy, batch=batch)
            if cause in RETRIES and label == "running":
                row["retryId"] = row["id"]
            self.save(row)
            self.open[key] = row

    @contextmanager
    def bind(self, owner, stage, **kwargs):
        with scope(ledger=self, category=self.category, owner=owner, stage=stage, reason="first", **kwargs):
            yield

    def safe(self, method, *args, **kwargs):
        try:
            return method(*args, **kwargs)
        except (sqlite3.Error, OSError, ValueError, TypeError, KeyError):
            self.incomplete = True
            logging.exception("费用与耗时记录不完整")

    def rates(self):
        with self.lock:
            return [{**json.loads(data), "version": version} for version, data in
                    self.db.execute("SELECT version,data FROM rates ORDER BY version DESC")]

    def rate(self, row):
        with self.lock:
            record = self.db.execute("""SELECT data FROM rates WHERE provider IN (?, '*') AND model=?
                AND effective<=? ORDER BY provider='*',effective DESC,version DESC LIMIT 1""",
                (row["provider"], row["model"], row["start"])).fetchone()
            return json.loads(record[0]) if record else None

    def add_rate(self, data):
        provider, model = data.get("provider"), data.get("model")
        unit, currency = data.get("unit"), data.get("currency")
        if not all(isinstance(x, str) and 0 < len(x.strip()) <= 160 for x in (provider, model)):
            raise ValueError("请填写网关域名与模型名称。")
        if not isinstance(unit, str) or unit not in UNITS or currency not in ("CNY", "USD") or not isinstance(data.get("prices"), dict):
            raise ValueError("请选择计费单位及币种。")
        prices = {k: str(bounded_number(data["prices"][k])) for k in UNITS[unit] if data["prices"].get(k) not in (None, "")}
        if not all(k in prices for k in UNITS[unit][:2]):
            raise ValueError("请完整填写单价。")
        provider = provider_name(provider.strip())
        rate = dict(provider=provider, model=model.strip(), prices=prices, unit=unit, currency=currency, effective=now())
        with self.lock, self.db:
            self.db.execute("INSERT INTO rates(provider,model,effective,data) VALUES(?,?,?,?)",
                            (provider, rate["model"], rate["effective"], json.dumps(rate)))
        return rate

    def confirm(self, data):
        if data.get("currency") not in ("CNY", "USD") or not isinstance(data.get("id"), str):
            raise ValueError("请选择请求和结算币种。")
        value = str(bounded_number(data.get("amount")))
        with self.lock, self.db:
            rows = self.rows("id=?", (data["id"],))
            if not rows or rows[0]["kind"] != "call" or not rows[0].get("end"):
                raise ValueError("请核对已结束的模型请求。")
            row = rows[0]
            self.db.execute("INSERT INTO corrections VALUES(?,?,?)", (row["id"], now(), json.dumps(row)))
            row.update(amount=value, currency=data["currency"], pricing="confirmed", reconciledAt=now())
            self.save(row)
        return {"ok": True}

    def brief(self, owner):
        with self.lock:
            version = self.db.execute("PRAGMA data_version").fetchone()[0]
            cached = self.cache.get(owner)
            if cached and cached[0] == version:
                return cached[1]
            rows = self.rows("category=? AND owner=?", (self.category, owner))
            if not rows:
                return None
            stamp = now()
            stats = summary(rows, stamp)
            latest = next((r for r in reversed(rows) if r["kind"] == "state"), None)
            if latest:
                current = [r for r in rows if r["stage"] == latest["stage"]]
                stats["step"] = {**money(current), "stage": latest["stage"],
                                 "processing": span_ms([r for r in current if r["kind"] != "state" or r["label"] == "running"], stamp)}
            if self.incomplete:
                stats["partial"] = True
            if all("end" in row for row in rows):
                self.cache[owner] = (version, stats)
            return stats

    def export_averages(self, start, end):
        # Group each task once, by the date of its first successful export.
        firsts = {}
        for r in self.rows("category='job' AND json_extract(data,'$.outcome')='completed'"):
            if r["stage"] == "final":
                firsts.setdefault(r["owner"], r)
        completed = [r for r in firsts.values() if start <= r["end"] < end and not r.get("partial")]
        times, priced, minutes = [], [], 0
        priced_count = 0
        for export in completed:
            rows = self.rows("category='job' AND owner=? AND seq<=?", (export["owner"], export["closedSeq"]))
            if any(r.get("partial") or r["status"] == "interrupted" for r in rows):
                continue
            times.append(span_ms([r for r in rows if r["kind"] == "state"], export["end"]))
            if not money(rows)["unknown"] and export.get("duration"):
                priced.extend(rows)
                minutes += export["duration"] / 60
                priced_count += 1
        return dict(count=len(times), priced=priced_count, amounts=money(priced), minutes=minutes,
                    elapsed=round(sum(times) / len(times)) if times else None)

    def report(self, owner=None, category=None, start=0, end=2**63-1, offset=0, limit=100, filters=None, extra_rows=()):
        where = "start>=? AND start<?"
        params = [start, end]
        if owner:
            where += " AND owner=? AND category=?"
            params.extend((owner, category))
        rows = self.rows(where, params)
        rows.extend(row for row in extra_rows if start <= row["start"] < end)
        rows.sort(key=lambda row: row["start"])
        if not owner:
            for r in rows:
                if r.get("end", 0) >= end:
                    r["end"] = end
                    r.pop("outcome", None)
        stamp = min(now(), end)
        if filters:
            rows = [r for r in rows if all(str(r.get(k)) == v for k, v in filters.items() if v)]
        stats = summary(rows, stamp, detail=bool(owner))
        stats["partial"] |= self.incomplete
        if not owner:
            stats["categories"] = groups(rows, "category", stamp)
            stats["models"] = groups(rows, "model", stamp)
            stats["stages"] = groups(rows, "stage", stamp)
            stats["reasons"] = groups(rows, "reason", stamp)
            stats["objects"] = groups(rows, "owner", stamp)
            for r in rows:
                stats["objects"][r["owner"]]["category"] = r["category"]
            exports = [r for r in rows if r.get("outcome") == "completed" and r["stage"] == "final"]
            stats["exportCount"] = len(exports)
            stats["providers"] = groups(rows, "provider", stamp)
            if not any((filters or {}).values()):
                stats["averages"] = self.export_averages(start, end)
        records = list(reversed(rows))
        return dict(summary=stats, records=records[offset:offset+limit], count=len(rows))


@contextmanager
def track(label, *, kind="local", cause=None, **fields):
    context = _current.get()
    ledger = context.get("ledger")
    if not ledger:
        yield {}
        return
    row = {k: v for k, v in context.items() if k != "ledger"}
    row.update(id=uuid4().hex, kind=kind, label=label, start=now(), status="running", **fields)
    if cause and cause != row["reason"]:
        row["reason"] = cause
        row.pop("retryId", None)
    if cause == "auto":
        row.pop("retryId", None)
    if row["reason"] in RETRIES:
        row["retryId"] = row.get("retryId") or row["id"]
    ledger.safe(ledger.save, row)
    try:
        with scope(parent=row["id"], reason=row["reason"], retryId=row.get("retryId")):
            yield row
    except BaseException as exc:
        row["error"] = type(exc).__name__
        if getattr(exc, "code", None) and isinstance(exc.code, int):
            row["error"] += " " + str(exc.code)
        ledger.safe(ledger.finish, row, "cancelled" if isinstance(exc, InterruptedError) else "failed")
        raise
    else:
        ledger.safe(ledger.finish, row)


def timed(label, **kwargs):
    def decorate(fn):
        @wraps(fn)
        def wrapped(*args, **kw):
            with track(label, **kwargs):
                return fn(*args, **kw)
        return wrapped
    return decorate


@contextmanager
def remote(label, provider, model, **units):
    with track(label, kind="call", provider=provider_name(provider), model=model, pricing="unknown",
               units={"calls": 1, **units}) as row:
        yield row
        if row:
            row["received"] = True


def running_context(ledger, job):
    # Jobs.run establishes and resets the outer context, even on early return.
    state = ledger.open.get((job["id"], None), {})
    _current.set({**_current.get(), "stage": job["stage"], "phase": phase(job),
                  "reason": state.get("reason", "first"), "parent": state.get("id"), "retryId": state.get("retryId")})


def action_cause(job, action):
    if action in ("retry", "retry_visual_shot"):
        return "manual"
    if action == "resume":
        return "resume"
    if action in ("regenerate", "redo_visual_shot", "redo_scene", "redo_storyboard", "replace_source",
                  "upgrade_visuals", "change_style"):
        return "redo"
    if ((action == "transcribe_recording" and job.get("transcriptRevision")) or
            (action == "preview_voice" and job.get("voicePreview")) or
            (action == "generate_voice" and job.get("voiceFull")) or
            (action == "generate_key_sample" and job.get("storyboardPhase") == "sample_review") or
            (action == "generate_script" and job.get("draftRevision")) or
            (action == "generate_storyboard_text" and job.get("storyboardPhase") == "text_review")):
        return "redo"
    return "first"


def phase(job):
    if job.get("recordingOperation"):
        return job.get("recordingPhase", "")
    return job.get({"storyboard": "storyboardPhase", "voice": "voiceState",
                    "recording": "recordingPhase"}.get(job["stage"]), "")


def job_state(ledger, job):
    status = job["status"]
    duration = None
    if status == "completed" and job["stage"] == "final":
        duration = job.get("usageDuration")
    ledger.transition(job["id"], job["stage"], status, phase(job), cause=job.get("usageCause", "first"),
                      duration=duration, legacy=not job.get("usageFromStart"))


@contextmanager
def operation(ledger, owner, stage, channel=None, **fields):
    state = ledger.open.get((owner, channel), {})
    with ledger.bind(owner, stage, **fields), scope(reason=state.get("reason", "first"),
            parent=state.get("id"), batch=state.get("batch"), retryId=state.get("retryId")):
        yield


class ModelEvents:
    """Read one private worker event stream, including failed SDK attempts."""
    def __init__(self, model):
        self.context = _current.get()
        self.ledger = self.context.get("ledger")
        self.model = model or {}
        self.row = None
        self.last = None
        self.count = 0
        self.pending = ""

    def read(self, stream):
        data = stream.read()
        lines = (self.pending + data).split("\n")
        self.pending = lines.pop()
        for line in lines:
            self.ledger.safe(self.event, line)
        return bool(data)

    def event(self, line):
        event = json.loads(line)
        stamp = event["time"]
        if event["type"] == "start":
            self.close("failed", stamp)
            self.count += 1
            row = {k: v for k, v in self.context.items() if k != "ledger"}
            row.update(id=uuid4().hex, kind="call", label="模型请求", status="running", start=stamp,
                       provider=provider_name(self.model.get("baseUrl") or event["provider"]),
                       model=event["model"], units={"calls": 1}, pricing="unknown", attempt=self.count)
            if self.last:
                row.update(reason="auto", retryId=row["id"], retryOf=self.last["id"], label="模型自动重试")
                if stamp > self.last["end"]:
                    self.ledger.save({**row, "id": uuid4().hex, "kind": "delay", "label": "重试等待",
                                      "start": self.last["end"], "end": stamp, "status": "ok"})
            self.row = row
            self.ledger.save(row)
        elif event["type"] == "end" and self.row:
            response(self.row, event)
            self.row["received"] = event["ok"]
            if not event["ok"]:
                self.row["error"] = event.get("error", "模型返回错误")
            self.close("ok" if event["ok"] else "failed", stamp)

    def close(self, status, stamp=None):
        if self.row:
            self.ledger.safe(self.ledger.finish, self.row, status, stamp)
            self.last = self.row
            self.row = None


def render_event(line):
    parts = line.split()
    if len(parts) not in (6, 7) or not active() or not all(p.isdigit() for p in parts[2:6]):
        return
    _, kind, first, stop, start, end, *status = parts
    context = _current.get()
    row = {k: v for k, v in context.items() if k != "ledger"}
    label = {"cache": "复用分段", "retry": "分段重试", "render": "分段渲染"}.get(kind)
    if not label:
        return
    row.update(id=uuid4().hex, label=f"{label} · 帧 {first}–{int(stop)-1}", kind="local",
               start=int(start), end=int(end), status="failed" if status == ["failed"] else "ok")
    if kind == "retry":
        row.update(reason="auto", retryId=row["id"])
    context["ledger"].safe(context["ledger"].save, row)
