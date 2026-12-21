"""Editable projects. Published files and revisions never depend on mutable job state."""
import json
import logging
from pathlib import Path
import re
import shutil
from tempfile import NamedTemporaryFile
from threading import RLock, Event
from uuid import uuid4
import wave

from . import composition as edit, composition_media as media, creative_provider, direction, illustrations, replica, usage
from .cover_design import image_connection
from .commercial_sound import write_foley
from .contracts import field
from .job_store import JobStore
from .jobs import Conflict, now_ms, upgrade_reference, VOICE_CATALOG
from .media import FPS, srt
from .picture_cache import digest, picture_key
from .production import ROOT, cached_result, drawing_input, node_task, request_digest
from .reference_observations import FRAME_NAME

MUSIC = ROOT / "public" / "music.wav"
RUNNING = {"queued", "running"}


def bind_reference(folder, preset, profile):
    selected = edit.art_direction(preset, profile)
    if preset and selected.get("version") == 3:
        profile = edit.video_preset_snapshot(preset)
    if direction.is_v3(profile):
        key = media.key(profile)
        selected.update(snapshot=key, revision=profile["evidence"]["revision"])
        JobStore.write_artifact(folder / "revisions", f"reference-{key}.json", profile)
    elif (profile and re.fullmatch(r"[0-9a-f]{32}", str(profile.get("referenceId")))):
        key = media.key(profile)
        selected["legacySnapshot"] = key
        JobStore.write_artifact(folder / "revisions", f"reference-{key}.json", profile)
    return selected


def selected_profile(folder, comp):
    selected = comp.get("direction") or {}
    if selected.get("version") != 3:
        return None
    key = selected["snapshot"]
    try:
        profile = json.loads((folder / "revisions" / f"reference-{key}.json").read_text(encoding="utf-8"))
        if media.key(profile) == key and direction.is_v3(profile):
            return profile
    except (OSError, ValueError):
        pass
    raise ValueError("项目锁定的参考版本缺失或已变化，请重新选择参考片。")


def public_reference_evidence(profile, root):
    """Expose only existing frames from the revision frozen in this job or project."""
    if not direction.is_v3(profile):
        return {}
    evidence = profile["evidence"]
    item = profile.get("referenceId")
    revision = evidence.get("frameRevision") or evidence.get("revision")
    segments = []
    valid = all(isinstance(value, str) and re.fullmatch(r"[0-9a-f]{32}", value)
                for value in (item, revision))
    if valid:
        folder = Path(root) / "douyin" / "items" / item / "keyframes"
        valid = not folder.is_symlink() and not folder.parent.is_symlink()
    for row in evidence["segments"]:
        available = []
        for frame in row.get("frames", []) if valid else []:
            name = frame.get("filename")
            if not isinstance(name, str) or not FRAME_NAME.fullmatch(name) or not name.startswith(f"ev_{revision}_"):
                continue
            path = folder / name
            if not path.is_symlink() and path.is_file():
                available.append({**frame, "url": f"/api/douyin/downloads/{item}/keyframes/{name}?v={revision}"})
        segments.append({**row, "frames": available})
    return {**evidence, "segments": segments}


def upload(folder, stream, length, name, video=False):
    suffix = Path(name).suffix.lower()
    if suffix not in ((".mp4", ".mov", ".m4v", ".webm", ".mkv") if video else
                      (".mp3", ".m4a", ".wav", ".aac", ".flac", ".ogg", ".aiff")):
        raise ValueError("请选择支持的视频或音频格式。")
    if not 1 <= length <= (4_000_000_000 if video else 500_000_000):
        raise ValueError("上传为空或过大，视频上限 4 GB，音频上限 500 MB。")
    with NamedTemporaryFile(dir=folder, suffix=suffix, delete=False) as out:
        path = Path(out.name)
        try:
            while length:
                chunk = stream.read(min(length, 1024*1024))
                if not chunk:
                    raise ValueError("上传中断。")
                out.write(chunk)
                length -= len(chunk)
        except BaseException:
            path.unlink(missing_ok=True)
            raise
    return path


def register_audio(folder, project, source, name, *, builtin=False):
    _, audio, _ = media.probe(source)
    if not audio:
        raise ValueError("没有找到音频轨道。")
    aid = uuid4().hex
    path = folder / "assets" / (aid + ".wav")
    media.ffmpeg("-i", source, "-map", "0:a:0", "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", path)
    with wave.open(str(path)) as wav:
        samples = wav.getnframes()
    if samples < media.SPF:
        raise ValueError("音频太短。")
    project["assets"][aid] = dict(name=name[:120], file=path.name, frames=samples//media.SPF,
                                  samples=samples, digest=digest(path), builtin=builtin)
    return aid


def add_audio(folder, p, source, name, role, **opts):
    aid = register_audio(folder, p, source, name, builtin=source == MUSIC)
    comp = p["composition"]
    clip = edit.clip_for(aid, comp["canvas"]["frames"], role, **opts)
    edit.validate_clip(clip, p["assets"], comp["canvas"]["frames"])
    comp["clips"].append(clip)


def snapshot_legacy(jobs, folder, p, data):
    jid = data.get("jobId")
    with jobs.lock:
        job = jobs.read(jid)
        completed = job["status"] == "completed"
        if job["version"] != data.get("version") or not (
                completed or (job["stage"], job["status"]) == ("preview", "review")):
            raise Conflict("请刷新原项目并在全片审片或完成后继续。")
        origin = jobs.folder(jid)
        timeline = jobs._read_optional(jid, "timeline.json")
        if not completed and job.get("scenario"):
            jobs.check_preview(job, timeline or {})
        p.update(origin=jid, sourceTitle=(job.get("draft") or {}).get("title") or job.get("sourceTitle") or "原项目")
        p["sourceTitle"] += " · 配乐版"
        if not timeline:
            if not completed:
                raise ValueError("原项目缺少时间线。")
            shutil.copyfile(origin / "final.mp4", folder / "source.mp4")
            p["notice"] = "仅保留了原成片混音，无法单独移除其中的音乐。"
            return
        live = timeline.get("productionMode") == "live_host"
        audio_dir = origin / "recordings" / timeline["recordingRevision"] if live else origin
        if not (audio_dir / "narration.wav").is_file() and completed:
            shutil.copyfile(origin / "final.mp4", folder / "source.mp4")
            p["notice"] = "缺少独立人声，已保留原成片混音。"
            return
        shutil.copyfile(audio_dir / "narration.wav", folder / "voice.wav")
        # A completed file is authoritative for the picture, never for the stems.
        if completed:
            shutil.copyfile(origin / "final.mp4", folder / "source.mp4")
        else:
            if timeline.get("assets"):
                (folder / "evidence").mkdir()
                for asset in timeline["assets"].values():
                    name = Path(asset["file"]).name
                    shutil.copyfile(origin / "evidence" / name, folder / "evidence" / name)
            if live:
                effects = timeline.get("hostEffects") or {}
                movie = effects["id"] + ".mp4" if effects.get("cutout") else "host.mp4"
                target = folder / "recordings" / timeline["recordingRevision"]
                target.mkdir(parents=True)
                shutil.copyfile(audio_dir / movie, target / movie)
            cached = jobs._read_optional(jid, ".picture-cache/ready.json")
            picture = origin / ".picture-cache/picture.mp4"
            if (cached and picture.exists() and cached.get("key") == picture_key(timeline, origin, "final")
                    and cached.get("sha256") == digest(picture)):
                shutil.copyfile(picture, folder / "picture.mp4")
        JobStore.write_artifact(folder, "original.json", timeline)


def prepare_base(folder, p):
    comp = p["composition"]
    source = next(folder.glob("source.*"), None)
    timeline_file = folder / "original.json"
    if source:
        canvas, audio = media.prepare_movie(source, folder / "picture.mp4")
        comp["canvas"] = canvas
        if audio and not timeline_file.exists():
            add_audio(folder, p, source, "视频原声", "voice")
    if not timeline_file.exists():
        return
    t = json.loads(timeline_file.read_text())
    frames = t["frames"]
    comp["canvas"] = dict(frames=frames, width=t.get("width", 1080), height=t.get("height", 1920), fps=FPS)
    commercial = bool(t.get("cinemaVersion") or t.get("explainerCinemaVersion"))
    add_audio(folder, p, folder / "voice.wav", "原项目人声", "voice",
              sourceIn=t.get("audioStart", 0), gainDb=1.5 if commercial else 0)
    if commercial and write_foley(folder / "effects.wav", t):
        add_audio(folder, p, folder / "effects.wav", "原项目拟音", "effect")
    if t.get("productionMode") != "live_host" and not t.get("referenceRender"):
        p["notice"] = "旧项目的默认音乐未保存历史版本，请核对配乐后导出。"
        if MUSIC.exists():
            add_audio(folder, p, MUSIC, "原项目默认配乐", "music", gainDb=-13.15 if commercial else -9.63)
    for cue in t.get("captions", []):
        comp["cues"].append(dict(start=round(cue["start"]*FPS), end=round(cue["end"]*FPS), text=cue["text"]))


class Projects:
    def __init__(self, jobs):
        self.jobs = jobs
        self.store = JobStore(jobs.root.parent / "projects")
        self.lock = RLock()
        self.stops = {}
        for p in self.store.iter_jobs(recovering=True):
            if p["status"] in RUNNING:
                self.finish(p, "failed", "工作台上次中断，请核对用量后重试。")

    def public(self, pid):
        p = self.store.read(pid)
        p.pop("requests", None)
        try:
            profile = selected_profile(self.store.folder(pid), p["composition"])
            if profile:
                p["referenceEvidence"] = public_reference_evidence(profile, self.jobs.root.parent)
        except ValueError as error:
            p["referenceIssue"] = str(error)
        p["generators"] = creative_provider.available()
        p["usage"] = self.jobs.ledger.safe(self.jobs.ledger.brief, pid)
        return p

    def save(self, p):
        p["version"] += 1
        self.store.save(p)

    def commit(self, p, comp, parent=None):
        folder = self.store.folder(p["id"])
        if comp.get("referenceRender", {}).get("version") == 3:
            # Cuts, duration changes and restores move the first beat along
            # with its shot. Refresh review ranges before saving the revision.
            for shot in comp["shots"]:
                shot["beats"][0]["frame"] = shot["start"]
            comp["styleReview"] = edit.timeline(comp)["styleReview"]
        revision = p["revision"]+1
        comp["revision"] = revision
        comp["parent"] = p["revision"] if parent is None else parent
        JobStore.write_artifact(folder / "revisions", f"{revision}.json", comp)
        p.update(composition=comp, revision=revision, status="review", preview=None, master=None,
                 questions=[], restoredFrom=None, proposal=None, error=None)

    def revision(self, p, revision):
        edit.integer(revision, 1, p["revision"])
        saved = self.store.read_optional(p["id"], f"revisions/{revision}.json")
        if not saved:
            raise ValueError("该版本不可用，请选择另一版。")
        return saved

    def create(self, data, video=None, *, reference_profile=None):
        pid = uuid4().hex
        folder = self.store.folder(pid)
        for name in ("assets", "cache", "revisions", "runs", "exports"):
            (folder / name).mkdir(parents=True)
        comp = dict(schemaVersion=2, shots=[], clips=[], cues=[], duck=True, canvas={})
        p = dict(id=pid, stage="composition", productionMode="composition", status="review",
                 sourceTitle="新视频", version=0, revision=0, createdAt=now_ms(), requests={}, assets={},
                 composition=comp, exports=[], sourceType="video", error=None)
        try:
            if video:
                stream, size, name = video
                file = upload(folder, stream, size, name, True)
                if not media.probe(file)[0]:
                    raise ValueError("文件中没有视频画面。")
                file.rename(folder / ("source" + file.suffix))
                p["sourceTitle"] = Path(name).stem[:80] or "本地视频"
            elif data.get("jobId"):
                snapshot_legacy(self.jobs, folder, p, data)
            else:
                prompt = field(data, "prompt", 1, 3000, "创作要求")
                frames = edit.integer(data.get("seconds", 30), 2, 180) * FPS
                ratio = data.get("ratio", "9:16")
                sizes = {"9:16": (1080, 1920), "16:9": (1920, 1080), "1:1": (1080, 1080)}
                if not isinstance(ratio, str) or ratio not in sizes:
                    raise ValueError("请选择有效画幅。")
                width, height = sizes[ratio]
                comp.update(prompt=prompt, canvas=dict(width=width, height=height, fps=FPS, frames=frames),
                            direction=bind_reference(folder, data.get("stylePresetId"), reference_profile))
                p.update(sourceType="idea", sourceTitle=prompt[:48])
                if data.get("music") is True:
                    if not MUSIC.is_file():
                        raise ValueError("未找到内置音乐，请取消勾选后自行导入。")
                    add_audio(folder, p, MUSIC, "内置配乐", "music", gainDb=-6)
                self.commit(p, comp)
            with self.lock:
                if p["sourceType"] == "video":
                    self.enqueue(p, {"target": "prepare"})
                elif data.get("autoProduce") is True:
                    external = data.get("external") is True
                    self.enqueue(p, {"target": "generate_video" if external else "generate",
                                     "requestId": pid, "autoExport": True,
                                     **({"artwork": data["artwork"]} if not external and data.get("artwork") else {})})
                else:
                    self.save(p)
            return self.public(pid)
        except Exception:
            if not (folder / "state.json").exists():
                shutil.rmtree(folder, ignore_errors=True)
            raise

    def delete(self, pid):
        with self.lock:
            p = self.store.read(pid)
            if p["status"] in RUNNING:
                raise Conflict("请先停止制作。")
            shutil.rmtree(self.store.folder(pid))
            self.jobs.ledger.safe(self.jobs.ledger.purge, pid)
            return {"id": pid, "deleted": True}

    def asset(self, pid, stream, size, name):
        folder = self.store.folder(pid)
        if not folder.exists():
            raise FileNotFoundError
        path = upload(folder, stream, size, name) if stream else MUSIC
        scratch = {"assets": {}}
        try:
            aid = register_audio(folder, scratch, path, name, builtin=not stream)
            with self.lock:
                p = self.store.read(pid)
                p["assets"].update(scratch["assets"])
                self.save(p)
                return {"id": aid, "project": self.public(pid)}
        finally:
            if stream:
                path.unlink(missing_ok=True)

    def file(self, pid, name):
        p = self.store.read(pid)
        folder = self.store.folder(pid)
        if any(name == a["file"] for a in p["composition"].get("artAssets", {}).values()):
            return folder / "evidence" / name
        if name == p["composition"].get("movie"):
            return folder / "assets" / name
        if name in p["assets"]:
            return folder / "assets" / p["assets"][name]["file"]
        if name in (p.get("preview"), p.get("master")):
            return folder / "cache" / name
        for item in p["exports"]:
            if name in (item["file"], item.get("subtitles")):
                return folder / "exports" / name
        if name == "picture.mp4" and p.get("baseReady"):
            return folder / name
        raise FileNotFoundError

    def mutate(self, pid, action, data, *, reference_profile=None):
        with self.lock:
            p = self.store.read(pid)
            if action == "cancel":
                if pid in self.stops and p.get("run", {}).get("id") == data.get("runId"):
                    self.stops[pid].set()
                return self.public(pid)
            rid = field(data, "requestId", 1, 100)
            fingerprint = media.key([action, data])
            if rid in p["requests"]:
                if p["requests"][rid] != fingerprint:
                    raise Conflict("请求编号已被使用。")
                return self.public(pid)
            if type(data.get("baseRevision")) is not int or data["baseRevision"] != p["revision"]:
                raise Conflict("草稿已更新，请刷新后再编辑。")
            prior = p["status"]
            if prior in RUNNING and not (action == "edits" and p["run"]["target"] in ("preview","export","mix")):
                raise Conflict("当前任务还在执行，请稍候或取消。")
            p["requests"][rid] = fingerprint
            if action == "edits":
                if not p["revision"]:
                    raise Conflict("请先完成素材准备。")
                if "restore" in data:
                    old = self.revision(p, data["restore"])
                    self.commit(p, old, old["parent"] if data.get("undo") else None)
                    p["restoredFrom"] = data["restore"]
                else:
                    self.commit(p, edit.apply_edits(p["composition"], p["assets"], data.get("operations")))
                if prior in RUNNING:
                    p["status"] = prior
                self.save(p)
            else:
                if "direction" in data:
                    raise ValueError("请选择跟随创意、内置风格或参考片。")
                if data.get("target") in ("generate", "generate_video"):
                    preset = data.get("stylePresetId")
                    automatic = data.get("autoStyle") is True
                    if automatic and (preset is not None or reference_profile is not None):
                        raise ValueError("请只选择一种动画风格。")
                    if automatic or preset is not None or reference_profile is not None:
                        data = {**data, "direction": bind_reference(self.store.folder(pid), preset, reference_profile)}
                self.enqueue(p, data)
            return self.public(pid)

    def enqueue(self, p, data):
        target = data.get("target")
        if target == "retry":
            if p["status"] not in ("cancelled", "failed") or p["run"]["revision"] != p["revision"]:
                raise Conflict("当前任务不能重试。")
            data = p["run"]["input"]
            target = data.get("target")
        if target not in ("prepare", "generate", "redraw", "plan", "revise", "voice", "beats", "mix", "preview", "export", "generate_music", "generate_video"):
            raise ValueError("请选择可用的制作操作。")
        if (target == "prepare") != (p["revision"] == 0):
            raise Conflict("素材准备状态已变化。")
        comp = p["composition"]
        if target in ("generate_music", "generate_video") and not creative_provider.available()[target[9:]]:
            raise ValueError("尚未配置这项生成服务。")
        if (target in ("generate", "generate_video") and
                (not comp.get("prompt") or ("direction" not in data and (comp["shots"] or comp.get("movie"))))):
            raise ValueError("请选择尚未生成的动画草稿。")
        if target == "redraw":
            edit.integer(data.get("index"), 0, len(comp["shots"])-1)
            field(data, "instruction", 1, 1000)
        if target in ("voice", "generate_music") and len(comp["clips"]) >= 24:
            raise ValueError("已达到 24 段上限。")
        if target == "revise" and not comp["shots"]:
            raise ValueError("生成动画后即可继续修改。")
        if target in ("plan", "revise", "voice", "generate_music"):
            field(data, "instruction", 1, 2000)
        if target in ("preview", "export") and comp.get("prompt") and not comp["shots"] and not comp.get("movie"):
            raise ValueError("请先生成动画。")
        pid = p["id"]
        stop = self.stops[pid] = Event()
        run = dict(id=uuid4().hex, revision=p["revision"], target=target, input=data, started=now_ms())
        p.update(run=run, status="queued", error=None, progressText="排队中", proposal=None)
        self.save(p)
        self.jobs.executor.submit(self.run, p, stop)

    def finish(self, p, status, error=None):
        p["run"].update(status=status, ended=now_ms(), error=error)
        JobStore.write_artifact(self.store.folder(p["id"]) / "runs", p["run"]["id"]+".json", p["run"])
        p.update(status=status, error=error, progressText="")
        self.save(p)

    def run(self, p, stop):
        pid = p["id"]
        def progress(text):
            if stop.is_set():
                raise InterruptedError
            with self.lock:
                state = self.store.read(pid)
                state.update(status="running", progressText=text)
                self.save(state)

        run = p["run"]
        try:
            with self.jobs.ledger.bind(pid, "composition", phase=run["target"], version=p["version"]):
                progress("准备素材")
                changes = self.process(p, progress, stop)
            with self.lock:
                state = self.store.read(pid)
                if stop.is_set():
                    raise InterruptedError
                if state["revision"] != run["revision"]:
                    # A frozen export is still valid for its original revision only.
                    changes = {k: v for k, v in changes.items() if k == "export"}
                state["assets"].update(p["assets"])
                if "composition" in changes:
                    self.commit(state, changes.pop("composition"))
                if "export" in changes:
                    state["exports"].append(changes.pop("export"))
                state.update(changes)
                done = any(e["revision"] == state["revision"] for e in state["exports"])
                self.finish(state, "completed" if done else "review")
                if (run["target"] == "revise" and state["revision"] > run["revision"]) or (
                        run["input"].get("autoExport") is True and
                        run["target"] in ("generate", "generate_video", "redraw")):
                    self.enqueue(state, {"target": "export"})
            # Only one worker can write preview files at a time.
            for old in (self.store.folder(pid) / "cache").glob("v*-*.mp4"):
                if old.name != state.get("preview"):
                    try:
                        old.unlink(missing_ok=True)
                    except OSError:
                        logging.warning("Could not remove stale preview %s", old.name)
        except Exception as exc:
            if not stop.is_set():
                logging.exception("Project %s run %s failed", pid, run["target"])
            with self.lock:
                state = self.store.read(pid)
                message = str(exc) if isinstance(exc, ValueError) else "制作失败，请检查素材或模型设置并重试。"
                self.finish(state, "cancelled" if stop.is_set() else "failed",
                            "已取消本次操作。" if stop.is_set() else message)
        finally:
            with self.lock:
                if self.stops.get(pid) is stop:
                    self.stops.pop(pid)

    def process(self, p, progress, stop):
        folder = self.store.folder(p["id"])
        comp, assets = p["composition"], p["assets"]
        run = p["run"]
        target, data = run["target"], run["input"]
        if target in ("generate", "generate_video") and "direction" in data:
            comp.update(direction=data["direction"], shots=[], movie=None)
            comp.pop("artAssets", None)
            comp.pop("referenceRender", None)
            comp.pop("styleReview", None)
        legacy = (comp.get("direction") or {}).get("legacySnapshot")
        if target == "generate" and legacy:
            # Keep the upgraded snapshot stable across interrupted requests.
            cached = folder / "cache" / f"measured-{legacy}.json"
            if cached.is_file():
                comp["direction"] = json.loads(cached.read_text())
            else:
                raw = json.loads((folder / "revisions" / f"reference-{legacy}.json").read_text())
                if media.key(raw) != legacy:
                    raise ValueError("项目原参考版本已变化，请重新选择。")

                def measured(percent, message):
                    if stop.is_set():
                        raise InterruptedError
                    progress(message)

                fresh = upgrade_reference(self.jobs.root.parent, raw, measured)
                comp["direction"] = bind_reference(folder, None, fresh)
                JobStore.write_artifact(cached.parent, cached.name, comp["direction"])
        if target == "prepare":
            progress("提取画面与原声")
            prepare_base(folder, p)
            return dict(composition=comp, baseReady=(folder / "picture.mp4").exists(), notice=p.get("notice"))
        if target in ("generate_music", "generate_video"):
            kind = target[9:]
            progress("生成配乐" if kind == "music" else "生成视频")
            request_id = media.key([p["id"], data["requestId"]])
            raw = folder / "assets" / (request_id + ".media")
            if not raw.exists():
                prompt = data.get("instruction") if kind == "music" else comp["prompt"]
                if kind == "video" and comp.get("direction"):
                    style = comp["direction"]
                    if style.get("version") == 3 or style.get("legacySnapshot"):
                        style = {key: style[key] for key in ("name", "palette")}
                    prompt += "\n画面风格 " + json.dumps(style, ensure_ascii=False)
                creative_provider.generate(kind, prompt, comp["canvas"]["frames"], request_id, raw, stop,
                                           canvas=comp["canvas"])
            if kind == "music":
                add_audio(folder, p, raw, "生成配乐", "music")
            else:
                video, _, frames = media.probe(raw)
                if not video or abs(frames-comp["canvas"]["frames"]) > 1:
                    raise ValueError("生成视频与目标时长不符，请检查生成服务。")
                path = folder / "assets" / (request_id+".mp4")
                canvas, _ = media.prepare_movie(raw, path)
                if canvas["frames"] != comp["canvas"]["frames"]:
                    raise ValueError("视频帧数与编辑时长不符。")
                comp.update(movie=path.name, canvas=canvas)
            return {"composition": comp}
        if target in ("generate", "redraw", "plan", "revise"):
            provider = self.jobs.storyboard_provider()
            choice = provider.resolve_choice(data.get("model"), "high")
            model = provider.runtime_config(choice["id"], choice["effort"])
            profile = selected_profile(folder, comp)

            def ask(prompt):
                if stop.is_set():
                    raise InterruptedError
                return node_task("agent", {"prompt": prompt}, model, should_stop=stop.is_set)

            def directed_request(prompt, refs, validate):
                if stop.is_set():
                    raise InterruptedError
                images = replica.reference_images(self.jobs.root.parent, profile, model,
                                                  self.jobs.model_provider, refs=refs)
                payload = drawing_input(prompt, images)
                # Identical text can have different reference images, even on
                # the same model after a re-analysis or provider configuration change.
                key = request_digest(payload["prompt"], model, [comp["direction"]["snapshot"], choice, images])

                def generate():
                    return validate(node_task("agent", payload, model, should_stop=stop.is_set))

                return cached_result(folder / "cache", f"directed-{key}.json", key, validate, generate), images

            def draw_shot(index, instruction=""):
                if profile:
                    edit.directed_draw(comp, index, profile, directed_request, instruction)
                else:
                    comp["shots"][index]["layers"] = edit.draw(comp, index, ask, instruction)
                if instruction:
                    comp["shots"][index]["brief"] = instruction

            if target == "revise":
                progress("理解修改要求")
                questions = p.get("questions", [])
                proposal = edit.propose(comp, assets, data["instruction"], ask, direct=True, questions=questions[-6:])
                if not proposal["operations"]:
                    return dict(questions=[*questions, dict(request=data["instruction"], summary=proposal["summary"])])
                edits, redraw = [], {}
                for operation in proposal["operations"]:
                    if operation.get("op") == "redraw":
                        index = edit.integer(operation.get("index"), 0, len(comp["shots"])-1)
                        if index in redraw:
                            raise ValueError("同一镜头收到了多条修改要求，请合并后重试。")
                        redraw[index] = field(operation, "instruction", 1, 1000)
                    else:
                        patch = operation.get("clip") if operation.get("op") == "clip.add" else operation.get("set")
                        if isinstance(patch, dict) and patch.get("asset") == "builtin":
                            aid = next((k for k, a in assets.items() if a.get("builtin")), None)
                            if not aid and not MUSIC.is_file():
                                raise ValueError("未找到内置音乐，请先上传音频素材。")
                            patch["asset"] = aid or register_audio(folder, p, MUSIC, "内置配乐", builtin=True)
                        edits.append(operation)
                if edits:
                    comp = edit.apply_edits(comp, assets, edits)
                for index, instruction in redraw.items():
                    progress(f"重绘第 {index+1} 镜")
                    with usage.scope(shot=index+1):
                        draw_shot(index, instruction)
                comp.setdefault("dialogue", []).extend(questions)
                comp["dialogue"].append(dict(request=data["instruction"], summary=proposal["summary"],
                                                             revision=p["revision"]+1))
                return dict(composition=comp)
            if target == "plan":
                progress("分析修改范围")
                return dict(proposal=edit.propose(comp, assets, data["instruction"], ask))
            if target == "generate" and profile:
                progress("按参考时段规划镜头与动作")
                comp.update(edit.directed_plan(comp, profile, directed_request))
                if data.get("artwork"):
                    def check():
                        if stop.is_set():
                            raise InterruptedError
                    canvas = comp["canvas"]
                    registry = self.store.read_optional(p["id"], "evidence.json") or {}
                    comp["artAssets"] = illustrations.prepare_artwork(self.jobs.root.parent, folder, profile,
                        comp["shots"], registry, data["artwork"], lambda: image_connection(self.jobs.model_provider),
                        progress, check, canvas=(canvas["width"], canvas["height"]), style=comp["style"])
                else:
                    for shot in comp["shots"]:
                        shot["direction"]["medium"] = "vector"
                for i in range(len(comp["shots"])):
                    progress(f'绘制第 {i+1} / {len(comp["shots"])} 镜')
                    with usage.scope(shot=i+1):
                        draw_shot(i)
            elif target == "generate":
                # Checkpoint only completed, validated work. A failed shot can resume independently.
                checkpoint = folder / "cache" / (media.key([comp["prompt"], comp["canvas"], comp.get("direction"), choice])+".json")
                if checkpoint.exists():
                    comp.update(json.loads(checkpoint.read_text()))
                else:
                    progress("规划分镜")
                    comp.update(edit.scene_plan(comp, ask))
                for i, shot in enumerate(comp["shots"]):
                    if not shot.get("layers"):
                        JobStore.write_artifact(checkpoint.parent, checkpoint.name, {k: comp[k] for k in ("shots", "background", "style")})
                        progress(f'绘制第 {i+1} / {len(comp["shots"])} 镜')
                        with usage.scope(shot=i+1):
                            shot["layers"] = edit.draw(comp, i, ask)
                        JobStore.write_artifact(checkpoint.parent, checkpoint.name, {k: comp[k] for k in ("shots", "background", "style")})
            else:
                index = data["index"]
                progress(f"重绘第 {index+1} 镜")
                draw_shot(index, data["instruction"])
            return dict(composition=comp)
        if target == "voice":
            progress("生成旁白")
            voice = data.get("voice", "longanzhi_v3")
            model = data.get("voiceModel", "cosyvoice-v3-flash")
            if not any(v["id"] == voice and v["model"] == model for v in VOICE_CATALOG["voices"]):
                raise ValueError("请选择可用音色。")
            audio, _ = self.jobs.production.voice(data["instruction"], model, voice)
            temp = folder / "cache" / "voice.wav"
            temp.write_bytes(audio)
            aid = register_audio(folder, p, temp, "AI 旁白")
            length = assets[aid]["frames"]
            if length > comp["canvas"]["frames"]:
                return dict(notice="旁白比画面长，已存到素材库。请缩短文稿或手动截取。")
            comp["clips"].append(edit.clip_for(aid, length, "voice"))
            return dict(composition=comp, notice=None)
        if target == "beats":
            progress("分析音乐重拍")
            clip = next((c for c in comp["clips"] if c["id"] == data.get("clipId") and c["role"] == "music"), None)
            if not clip or len(comp["shots"]) < 2:
                raise ValueError("卡点需要音乐片段和至少两段动画。")
            cuts = media.beat_cuts(folder / "assets" / assets[clip["asset"]]["file"], clip, comp["shots"])
            if cuts == [s["end"] for s in comp["shots"][:-1]]:
                raise ValueError("附近未找到更合适的切点，已保留原时序。")
            times = "、".join(f"{v/FPS:.2f}" for v in cuts)
            return dict(proposal=dict(summary=f"按重拍调整切点至 {times} 秒，画面需重新渲染。",
                                      operations=[{"op": "cuts", "frames": cuts}]))
        if target == "mix":
            progress("试听混音")
            master = media.mix(folder, comp, assets)
            if not master:
                raise ValueError("请添加至少一个未静音的声音片段。")
            return {"master": master.name}
        canvas = comp["canvas"]
        picture = folder / "picture.mp4"
        if comp.get("movie"):
            picture = folder / "assets" / comp["movie"]
        elif comp.get("prompt") or not picture.exists():
            if comp.get("prompt"):
                timeline = edit.timeline(comp)
                if timeline.get("referenceRender", {}).get("version") == 3:
                    direction.verify_scenes(timeline["scenes"], selected_profile(folder, comp), ready=True)
                    if timeline["styleReview"]["status"] == "blocked":
                        raise ValueError("逐镜检查仍有待补素材，请先修订画面。")
                    progress("检查画面、动作与构图")
                    self.jobs.production.audit_layout(timeline, folder, cancelled=stop.is_set)
            else:
                timeline = json.loads((folder / "original.json").read_text())
            progress("准备画面")
            cache = self.jobs.production.pictures

            def on_progress(percent):
                if percent % 5 == 0:
                    progress(f"渲染画面 {percent}%")

            picture = cache.prepare(timeline, folder, "final", on_progress, stop.is_set, lambda _: None)
        progress("合成音轨")
        audio = media.mix(folder, comp, assets)
        progress("封装并核验成片")
        name = f'v{p["revision"]}-{run["id"]}.mp4'
        dest = folder / ("exports" if target == "export" else "cache") / name
        media.deliver(picture, audio, canvas, dest)
        if target == "preview":
            return {"preview": name, "master": audio.name if audio else None}
        result = dict(revision=p["revision"], file=name, createdAt=now_ms(), audio=bool(audio))
        if comp["cues"]:
            result["subtitles"] = dest.with_suffix(".srt").name
            dest.with_suffix(".srt").write_text(srt([dict(start=c["start"]/FPS, end=c["end"]/FPS,
                                                         text=c["text"]) for c in comp["cues"]]))
        return {"export": result, "master": audio.name if audio else None}
