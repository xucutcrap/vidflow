"""Time-indexed reference observations. Physical measurements are separate from editorial inference."""
from bisect import bisect_left
from copy import deepcopy
from fractions import Fraction
import hashlib
import json
import math
from pathlib import Path
import re
from statistics import median
import subprocess
import tempfile
from uuid import uuid4

from . import usage

FRAME_NAME = re.compile(r"(?:kf_\d{2}|ev_[0-9a-f]{32}_\d{6,})\.jpg")
SCAN_FPS = 8
BLOCK_SECONDS = 45
MAX_SEGMENT_SECONDS = 6
EDITABLE_TEXT = {"note": 800, "function": 180, "action": 240, "camera": 240, "transition": 240}


def media_geometry(stream):
    width, height = int(stream["width"]), int(stream["height"])
    sar = stream.get("sample_aspect_ratio", "1:1")
    try:
        ratio = Fraction(sar.replace(":", "/"))
        if not 0 < ratio < 100:
            ratio = Fraction(1)
    except (ValueError, ZeroDivisionError, AttributeError):
        ratio = Fraction(1)
    rotation = next((x["rotation"] for x in stream.get("side_data_list", []) if "rotation" in x),
                    (stream.get("tags") or {}).get("rotate", 0))
    rotate = round(float(rotation)) % 360
    display_width, display_height = round(width * ratio), height
    aspect = Fraction(width, height) * ratio
    if rotate in (90, 270):
        display_width, display_height = display_height, display_width
        aspect = 1 / aspect
    orientation = "横屏" if aspect > 1 else "竖屏" if aspect < 1 else "方形"
    return {"width": display_width, "height": display_height, "rotation": rotate,
            "encodedWidth": width, "encodedHeight": height, "pixelAspect": str(ratio),
            "aspectLabel": f"{aspect.numerator}:{aspect.denominator} {orientation}"}


def probe_reference(path):
    result = subprocess.run(["ffprobe", "-v", "error", "-print_format", "json", "-show_format",
                             "-show_streams", str(path)], check=True, capture_output=True, timeout=30)
    data = json.loads(result.stdout)
    stream = next((x for x in data["streams"] if x["codec_type"] == "video"
                   and not x.get("disposition", {}).get("attached_pic")), None)
    if not stream:
        raise ValueError("参考片未找到视频轨道。")
    # Input-side -ss is relative to the container start, as is the timeline
    # exposed by the video element. Stream duration alone loses the tail of
    # delayed video tracks and makes early/short audio extend past its end.
    def seconds(value, default=None):
        try:
            number = float(value)
        except (ValueError, TypeError):
            return default
        return number if math.isfinite(number) else default

    container = data.get("format") or {}
    origin = seconds(container.get("start_time"), 0)
    video_start = seconds(stream.get("start_time"), origin)
    length = seconds(stream.get("duration"))
    duration = length + video_start - origin if length and length > 0 else seconds(container.get("duration"), 0)
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError("无法读取参考片视频轨时长。")
    audio = next((x for x in data["streams"] if x["codec_type"] == "audio"), None)
    audio_start = seconds(audio.get("start_time"), origin) if audio else None
    audio_length = seconds(audio.get("duration")) if audio else None
    audio_window = None
    if audio:
        start = audio_start - origin
        end = min(duration, start + audio_length) if audio_length is not None else duration
        if end > max(0, start):
            audio_window = [round(max(0, start), 6), round(end, 6)]
    try:
        fps = float(Fraction(stream.get("avg_frame_rate", "0/1")))
    except (ValueError, ZeroDivisionError):
        fps = 0
    return {**media_geometry(stream), "duration": round(duration, 6), "fps": round(fps, 4),
            "videoTimeBase": stream.get("time_base"), "videoStart": video_start, "containerStart": origin,
            "audioStart": audio_start, "audioWindow": audio_window,
            "hasAudio": bool(audio), "colorSpace": stream.get("color_space"),
            "colorTransfer": stream.get("color_transfer")}


def _ffmpeg(args, timeout=240):
    try:
        return subprocess.run(["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-threads", "3",
                               "-filter_threads", "2", "-filter_complex_threads", "2", *args],
                              check=True, capture_output=True, text=True, timeout=timeout).stdout
    except (OSError, subprocess.SubprocessError) as exc:
        raise ValueError("未能完整读取参考视频。请检查 FFmpeg 和原视频是否可用。") from exc


@usage.timed("分段检测画面变化")
def scan(video, duration, progress_cb=None):
    # Keep the preceding second when seeking across block boundaries so that
    # scene_score and inter-frame luma differences don't reset at the seam.
    points = []
    for start in range(0, math.ceil(duration), BLOCK_SECONDS):
        offset, end = max(0, start - 1), min(duration, start + BLOCK_SECONDS)
        if progress_cb:
            progress_cb(14 + round(17 * start / duration), f"正在查找视频第 {start} 至 {end:g} 秒之间的镜头切换。")
        raw = _ffmpeg(["-ss", str(offset), "-t", str(end - offset), "-i", str(video),
                       "-map", "0:V:0", "-an", "-vf",
                       f"fps={SCAN_FPS},scale=160:-2,format=yuv420p,select='gte(scene,0)',"
                       "signalstats,metadata=mode=print:file=-", "-f", "null", "-"])
        for frame in raw.split("frame:")[1:]:
            ts = round(offset + float(re.search(r"pts_time:(\S+)", frame)[1]), 6)
            if start <= ts < end:
                score = float(re.search(r"lavfi.scene_score=(\S+)", frame)[1])
                change = float(re.search(r"lavfi.signalstats.YDIF=(\S+)", frame)[1])
                points.append((ts, score, round(change / 255, 5)))
    if duration > 1 and (not points or duration - points[-1][0] > 1):
        raise ValueError("参考片尾部无法完整解码，未替换已有拆解。")
    return points


def candidates(points, threshold=.22):
    """The detector scores visual discontinuity, not a proven edit or a hard cut."""
    out = []
    for ts, score, _ in points:
        if score < threshold or ts <= 0:
            continue
        if out and ts - out[-1][0] < .25:
            if score > out[-1][1]:
                out[-1] = (ts, score)
        else:
            out.append((ts, score))
    return [ts for ts, _ in out]


def plan_segments(duration, points, cuts):
    """Split for analysis coverage, keeping proxy detections distinct from gap-fill windows."""
    bounds = [0, *(x for x in cuts if 0 < x < duration), duration]
    segments, times = [], [p[0] for p in points]
    for left, right in zip(bounds, bounds[1:]):
        n = math.ceil((right - left) / MAX_SEGMENT_SECONDS)
        for j in range(n):
            start = round(left + (right-left) * j/n, 6)
            end = round(left + (right-left) * (j+1)/n, 6)
            group = points[bisect_left(times, start):bisect_left(times, end)]
            # The first sample may compare different shots. Don't count it as acting.
            boundary_score = group[0][1] if group and not j and start else None
            inner = group[1:] if not j else group
            peak = max(inner, key=lambda p: p[2], default=None)
            mean = sum(p[2] for p in inner) / len(inner) if inner else None
            peak_time = peak[0] if peak and peak[2] > .004 else None
            span = end - start
            wing = min(.35, span * .18)
            requests = [(start, "boundary"), (start+wing, "after"), ((start+end)/2, "middle"),
                        (end-wing, "before")]
            if peak_time:
                requests.append((peak_time, "peak"))
            accepted = []
            for target, role in sorted(requests):
                if accepted and target - accepted[-1]["time"] < min(.12, span / 8):
                    accepted[-1]["role"] += "+" + role
                else:
                    accepted.append({"time": round(target, 6), "role": role})
            segments.append({"id": f"S{len(segments)+1:04}", "start": start, "end": end,
                             "boundary": "opening" if start == 0 else "candidate" if j == 0 else "coverage",
                             "boundaryScore": boundary_score,
                             "motion": {"samples": len(inner), "meanChange": round(mean, 5) if mean is not None else None,
                                        "peakChange": peak[2] if peak else None, "peakTime": peak_time},
                             "observations": "", "function": "", "modes": [], "action": "", "camera": "",
                             "transition": "", "note": "", "confidence": "measured", "frames": accepted})
    return segments


def _extract_block(video, out, meta, times, offset, first, revision):
    # Choose the first decoded picture on or after each target. Save actual PTS,
    # not the request time. Multiple targets on a VFR hold may share a picture.
    # libavutil caps expression depth. Fold long sums into a balanced tree.
    terms = [f"gte(t,{t-offset:.6f})*(isnan(prev_selected_t)+lt(prev_selected_t,{t-offset:.6f}))"
             for t in times]
    while len(terms) > 1:
        terms = ["(" + "+".join(terms[i:i+8]) + ")" for i in range(0, len(terms), 8)]
    expr = terms[0]
    scale = min(1, 864 / max(meta["width"], meta["height"]), 480 / min(meta["width"], meta["height"]))
    width, height = (max(2, round(meta[k] * scale / 2)*2) for k in ("width", "height"))
    pattern = f"ev_{revision}_%06d.jpg"
    raw = _ffmpeg(["-ss", str(offset), "-t", str(min(meta["duration"], times[-1] + 1) - offset),
                   "-i", str(video), "-map", "0:V:0", "-an", "-vf",
                   f"select='{expr}',metadata=mode=add:key=vf:value=1,metadata=mode=print:key=vf:file=-,"
                   f"scale={width}:{height},setsar=1", "-fps_mode", "passthrough",
                   "-q:v", "3", "-start_number", str(first), str(out / pattern)])
    result = []
    for index, match in enumerate(re.finditer(r"pts_time:(\S+)", raw), first):
        name = pattern % index
        data = (out / name).read_bytes()
        if not data:
            raise ValueError("参考帧写入失败。")
        result.append({"filename": name, "time": round(offset + float(match[1]), 6),
                       "sha256": hashlib.sha256(data).hexdigest()})
    return result


@usage.timed("提取动作序列与前后帧")
def extract_segments(video, folder, meta, points, cuts, progress_cb=None):
    revision = uuid4().hex
    folder = Path(folder)
    folder.mkdir(exist_ok=True, parents=True)
    segments = plan_segments(meta["duration"], points, cuts)
    frames, blocks = [], {}
    for s in segments:
        for f in s["frames"]:
            blocks.setdefault(int(f["time"] // BLOCK_SECONDS)*BLOCK_SECONDS, []).append(f["time"])
    with tempfile.TemporaryDirectory(dir=folder, prefix="extract-") as tmp:
        for offset, times in blocks.items():
            if progress_cb:
                progress_cb(32 + round(18 * offset / meta["duration"]), f"正在从视频第 {offset:g} 秒开始选取代表画面。")
            frames.extend(_extract_block(video, Path(tmp), meta, times, offset, len(frames), revision))
        if not frames:
            raise ValueError("未提取到有效画面，未替换已有拆解。")
        for f in frames:
            (Path(tmp)/f["filename"]).replace(folder/f["filename"])
    stamps = [f["time"] for f in frames]
    for segment in segments:
        chosen = []
        for requested in segment["frames"]:
            i = bisect_left(stamps, max(segment["start"], requested["time"] - .0001))
            if i >= len(stamps) or stamps[i] >= segment["end"]:
                continue
            if chosen and chosen[-1]["filename"] == frames[i]["filename"]:
                chosen[-1]["role"] += "+" + requested["role"]
            else:
                chosen.append({**frames[i], "role": requested["role"]})
        segment["frames"] = chosen
        if not chosen:
            segment["confidence"] = "unknown"
    with open(video, "rb") as source:
        fingerprint = hashlib.sha256()
        for buffer in iter(lambda: source.read(1024 * 1024), b""):
            fingerprint.update(buffer)
        digest = fingerprint.hexdigest()
    return {"revision": revision, "frameRevision": revision, "sourceSha256": digest, "scanFps": SCAN_FPS,
            "segments": segments, "rules": [], "conflicts": [],
            "measurement": "时间为视频相对秒。画面变化为相邻代理帧亮度绝对差均值，不能直接当成切镜或人物动作。"}


def caption_hints(segments):
    """Find recurring bands of changing, centred text. Only advise supported rows."""
    bands = {}
    for row in segments:
        row.pop("captionHintY", None)
        for region in row.get("textRegions", []):
            x, y, w, h = region["rect"]
            center = y + h / 2
            # Bold outlined captions often have poorer OCR confidence. Only
            # accept those candidates in a centred, recurring lower band.
            lower = center >= .7 and abs(x + w/2 - .5) <= .09 and w >= .15
            if (region["change"] != "changed" or region["confidence"] < (.5 if lower else .65)
                    or not .4 <= center <= .92 or abs(x + w/2 - .5) > .18
                    or not .01 <= h <= (.09 if lower else .075)):
                continue
            text = "".join(word[2] for word in row.get("speech", []))
            corroborated = any(len(sample["text"]) >= 3 and sample["text"] in text
                               for sample in region.get("samples", []))
            key = round(center * 40)
            group = bands.setdefault(key, {})
            if row["id"] not in group or corroborated:
                group[row["id"]] = (center, corroborated)
    for group in sorted(bands.values(), key=len):
        if len(group) < 3 or (len(group) < len(segments) / 2 and sum(v[1] for v in group.values()) < 2):
            continue
        y = round(median(value[0] for value in group.values()), 4)
        for row in segments:
            if row["id"] in group:
                row["captionHintY"] = y


def summarize_evidence(blueprint):
    """Recompute diagnostics from observations without changing the meaning of legacy fields."""
    evidence = blueprint["evidence"]
    segments = evidence["segments"]
    caption_hints(segments)
    conflicts, totals = [], {}
    missing, unobserved = [], []
    for row in segments:
        if not row["frames"]:
            missing.append(row["id"])
        if not row["observations"] and not row["modes"] and not any(row.get(k) for k in EDITABLE_TEXT):
            unobserved.append(row["id"])
        for mode in row["modes"]:
            stats = totals.setdefault(mode, {"segments": 0, "seconds": 0})
            stats["segments"] += 1
            stats["seconds"] = round(stats["seconds"] + row["end"] - row["start"], 6)
    transcript = blueprint.get("transcript") or {}
    if (evidence.get("speechTiming") or {}).get("failed"):
        conflicts.append({"code": "local-asr-failed", "message": "本机逐词识别失败，请检查本地语音环境。本次未向语音服务发送原音。", "segments": []})
    if transcript.get("reusedFrom"):
        conflicts.append({"code": "reused-transcript", "message": "本次未获得新转写，已沿用同一原片的既有转写和口播规则。", "segments": []})
    elif transcript.get("source") == "asr-unconfigured":
        conflicts.append({"code": "no-asr", "message": "未配置百炼语音识别，本次仅分析画面与音频信号。配置后重新拆解可补充口播。", "segments": []})
    elif transcript.get("source") in ("dashscope-qwen3-asr-flash", "faster-whisper") and not transcript.get("segments"):
        conflicts.append({"code": "no-transcript", "message": "未识别出有效口播，未提炼口播模板。", "segments": []})
    if missing:
        conflicts.append({"code": "missing-frames", "message": "部分区间没有解码到画面，请核对原片。",
                          "segments": missing})
    if unobserved and not evidence.get("wholeFilm"):
        conflicts.append({"code": "unobserved", "message": "部分区间仅有信号测量，人物、动作与镜头仍待核对。",
                          "segments": unobserved})
    visual = blueprint.get("visualSystem") or {}
    family = (visual.get("rendering") or {}).get("family")
    description = " ".join(str(visual.get(k) or "") for k in ("visualNotes", "motifStyle"))
    if family in ("paper-workbench", "editorial") and "漫画" in description and "网点" in description:
        conflicts.append({"code": "legacy-visual-mismatch", "message": "旧分类与网点漫画描述并存，请逐段核对窗口是否为画中道具。",
                          "segments": [s["id"] for s in segments if "halftone-comic" in s["modes"]]})
    if family and totals and family not in totals:
        conflicts.append({"code": "unverified-family", "message": "全片旧标签未获当前片段支持，不能据此指定所有镜头。",
                          "segments": [s["id"] for s in segments if s["modes"]]})
    if (blueprint.get("telemetry") or {}).get("colorTransfer") in ("smpte2084", "arib-std-b67"):
        conflicts.append({"code": "hdr", "message": "原片为 HDR，代理帧与色板仅供构图参考，配色需复核。", "segments": []})
    stamps = [0, *(f["time"] for s in segments for f in s["frames"]), segments[-1]["end"]]
    evidence.update(conflicts=conflicts, modeStats=totals, frameCount=len(stamps)-2,
                    maxGapSeconds=round(max(right-left for left, right in zip(stamps, stamps[1:])), 6))
    return blueprint


def carry_annotations(previous, current, *, offline=False):
    """Carry only observations of identical source ranges, never a global mode."""
    old, fresh = (previous or {}).get("evidence"), current.get("evidence")
    if (not offline and fresh and ((previous or {}).get("transcript") or {}).get("segments")
            and not (current.get("transcript") or {}).get("segments")):
        if not old or not old.get("sourceSha256") or old["sourceSha256"] != fresh.get("sourceSha256"):
            raise ValueError("本次未获得转写，无法验证原片与旧转写一致。已保留旧版，请检查语音识别设置。")
        current["transcript"] = {**deepcopy(previous["transcript"]), "reusedFrom": old["revision"]}
        if "narrationSystem" in previous:
            current["narrationSystem"] = deepcopy(previous["narrationSystem"])
        current.setdefault("contracts", {})["scriptPromptBlock"] = (previous.get("contracts") or {}).get("scriptPromptBlock", "")
    if not old or not fresh:
        return current
    if old.get("sourceSha256") != fresh["sourceSha256"]:
        if offline:
            raise ValueError("原片摘要已改变，不能把已有分析套入另一条视频。请重新深度拆解。")
        return current
    by_range = {(s["start"], s["end"]): s for s in old["segments"]}
    reuse_words = ((offline or (current.get("transcript") or {}).get("reusedFrom"))
                   and (old.get("speechTiming") or {}).get("words")
                   and not (fresh.get("speechTiming") or {}).get("words")
                   and len(fresh["segments"]) == len(by_range)
                   and all((s["start"], s["end"]) in by_range for s in fresh["segments"]))
    if reuse_words:
        fresh["speechTiming"] = {**old["speechTiming"], **({"failed": True}
                                  if (fresh.get("speechTiming") or {}).get("failed") else {}),
                                 "reusedFrom": old["revision"]}
    support_map, corrected = {}, set()
    for row in fresh["segments"]:
        match = by_range.get((row["start"], row["end"]))
        if not match:
            continue
        support_map[match["id"]] = row["id"]
        if reuse_words:
            row["speech"] = deepcopy(match.get("speech", []))
        if match.get("manualFields"):
            corrected.add(row["id"])
        if offline:
            for key in ("observations", "function", "modes", "action", "camera", "transition", "note",
                        "confidence", "manualFields"):
                if key in match:
                    row[key] = deepcopy(match[key])
        elif match.get("manualFields"):
            for key in match["manualFields"]:
                row[key] = deepcopy(match[key])
            row.update(manualFields=list(match["manualFields"]), confidence="manual")
    if any(s.get("manualFields") and s["id"] not in support_map for s in old["segments"]):
        raise ValueError("重新测量后，原有人工批注的时间区间已变化，已保留上次版本。")
    if offline:
        for key in ("observationModel", "analysisRoute"):
            if key in old:
                fresh[key] = deepcopy(old[key])
        fresh["rules"] = [{**rule, "support": [support_map[k] for k in rule["support"]]}
                          for rule in old.get("rules", []) if all(k in support_map for k in rule["support"])]
    fresh["rules"] = [r for r in fresh["rules"] if not corrected.intersection(r["support"])]
    return summarize_evidence(current)


def revise_evidence(existing, edits=None):
    evidence = deepcopy(existing)
    if edits is not None:
        if not isinstance(edits, dict) or set(edits) != {"revision", "segments"}:
            raise ValueError("请仅提交证据版本和需要校正的片段。")
        if evidence.get("revision") != edits["revision"]:
            raise ValueError("证据版本已变化，请刷新后重新校正。")
        if not isinstance(edits["segments"], list) or not edits["segments"]:
            raise ValueError("缺少需要校正的片段。")
        rows = {s["id"]: s for s in evidence["segments"]}
        changes = set()
        for patch in edits["segments"]:
            if (not isinstance(patch, dict) or not isinstance(patch.get("id"), str)
                    or patch["id"] not in rows or patch["id"] in changes):
                raise ValueError("校正的片段编号无效或重复。")
            if len(patch) < 2 or set(patch) - {"id", "modes", *EDITABLE_TEXT}:
                raise ValueError("只允许校正叙事作用、表现方式、动作、运镜、转场和批注。")
            row = rows[patch["id"]]
            fields = set(row.get("manualFields", []))
            for key, limit in EDITABLE_TEXT.items():
                if key in patch:
                    if not isinstance(patch[key], str) or len(patch[key]) > limit or "\0" in patch[key]:
                        raise ValueError(f"请填写有效的文字，最多 {limit} 字。")
                    row[key] = patch[key].strip()
                    fields.add(key)
            if "modes" in patch:
                modes = patch["modes"]
                if not isinstance(modes, list) or len(modes) > 12 or any(
                    not isinstance(m, str) or not m.strip() or len(m) > 64 or "\0" in m for m in modes
                ):
                    raise ValueError("表现方式最多 12 个，每个 1 至 64 字。")
                row["modes"] = list(dict.fromkeys(m.strip() for m in modes))
                fields.add("modes")
            row.update(confidence="manual", manualFields=sorted(fields))
            changes.add(row["id"])
        # A correction can invalidate the inference. Preserve it in the old revision only.
        evidence["rules"] = [r for r in evidence["rules"] if not changes.intersection(r["support"])]
    evidence.setdefault("frameRevision", evidence["revision"])
    evidence["revision"] = uuid4().hex
    return evidence


@usage.timed("整理全片动作序列")
def motion_sheets(evidence, folder, destination):
    """Pack time-ordered samples in one ffmpeg pass. Keep the overview JPEGs at full resolution."""
    frames = [f for row in evidence["segments"] for f in row["frames"]]
    if len(frames) < 2:
        return [], {}
    # Bound image count and resolution for gateways. Dense, long videos still
    # cover both ends and the entire timeline, never just the first N frames.
    max_sheets = 12
    side = min(10, max(8, math.ceil(math.sqrt(len(frames) / max_sheets))))
    capacity = max_sheets * side**2
    if len(frames) > capacity:
        frames = [frames[round(i * (len(frames)-1) / (capacity-1))] for i in range(capacity)]
    columns = min(side, math.ceil(math.sqrt(len(frames))))
    rows = min(side, math.ceil(len(frames) / columns))
    edge = 1280 // side
    layout = (f"scale={edge}:{edge}:force_original_aspect_ratio=decrease:force_divisible_by=2,"
              f"setsar=1,tile={columns}x{rows}:padding=2")
    output = Path(destination)
    # Streaming to disk avoids assembling a second in-memory copy of a long film.
    with (output / "sequence.mjpg").open("wb") as stream:
        for frame in frames:
            stream.write((Path(folder) / frame["filename"]).read_bytes())
    _ffmpeg(["-f", "mjpeg", "-i", str(output / "sequence.mjpg"), "-vf", layout,
             "-q:v", "10", "-threads", "2", str(output / "sheet_%03d.jpg")])
    sheets = sorted(output.glob("sheet_*.jpg"))
    if len(sheets) != math.ceil(len(frames) / (columns * rows)):
        raise ValueError("未能完整整理参考片动作序列，请重新拆解。")
    return sheets, {"columns": columns, "rows": rows, "seconds": [f["time"] for f in frames]}


def synthesis_context(evidence):
    """Bound only the overview prompt. Detailed rows and their support stay in the saved revision."""
    if not evidence:
        return {}
    known = [r for r in evidence["segments"] if r.get("observations") or r.get("manualFields")]
    if not known:
        return {"measuredOnly": True, "segments": len(evidence["segments"])}
    # Include minority modes even if they flash by between regular samples.
    indices = {round(i*(len(known)-1)/31) for i in range(32)}
    seen = set()
    for index, row in enumerate(known):
        if len(indices) < 48 and set(row["modes"]) - seen:
            indices.add(index)
            seen.update(row["modes"])
    return {"observed": len(known), "total": len(evidence["segments"]),
            "examples": [{key: known[i][key] for key in
                          ("id", "start", "end", "function", "modes", "observations", "action", "camera", "transition", "note")}
                         for i in sorted(indices)]}
