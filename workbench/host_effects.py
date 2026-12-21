"""On-device portrait matte and hand tracking for normalized, upright recordings."""
import itertools
import json
import math
from pathlib import Path
import platform
import re
import subprocess
import sys
import time

from .media import FPS, ffprobe

GESTURES = {"point": "食指指向", "pinch": "捏合", "palm": "张开手掌"}


def with_background(effects, background, color):
    if background not in ("original", "transparent", "solid", "gradient"):
        raise ValueError("请选择原片、透明、纯色或渐变背景。")
    if not isinstance(color, str) or not re.fullmatch(r"#[a-fA-F0-9]{6}", color):
        raise ValueError("请选择有效的人像背景颜色。")
    if background != "original" and not effects["visibleFrames"]:
        raise ValueError("没有识别到人像，无法更换背景。")
    return {**effects, "cutout": background != "original", "background": background, "color": color}


def available():
    return sys.platform == "darwin" and int(platform.mac_ver()[0].split(".")[0] or 0) >= 12


def director_cues(gestures, transcript, media):
    """Send short spoken anchors and dominant movements, never video or full tracks."""
    words = [w for segment in transcript["segments"] for w in segment["words"]]
    cues = []
    for gesture in gestures:
        start, end = gesture["start"], gesture["end"]
        spoken = "".join(w["text"] for w in words if w["end_time"] * FPS > (start - 5) * 1000
                         and w["begin_time"] * FPS < (end + 5) * 1000)
        if not spoken:
            continue
        item = {"gesture": GESTURES[gesture["kind"]], "spoken": spoken[:50], "frame": start, "endFrame": end}
        if gesture["kind"] == "point":
            x = sum(p[3] for p in gesture["points"]) * media["width"]
            y = sum(p[4] for p in gesture["points"]) * media["height"]
            item["direction"] = ("右" if x > 0 else "左") if abs(x) > abs(y) else ("下" if y > 0 else "上")
        cues.append(item)
    return cues


def hand_pose(points, aspect):
    """Classify in square-pixel space. Missing joints are not curled fingers."""
    wrist, thumb, index_base, index_pip, tip, middle_base, *others = points
    base = middle_base or index_base
    if not wrist or not base or not tip or not index_pip:
        return None

    def distance(a, b):
        return math.hypot((a[0] - b[0]) * aspect, a[1] - b[1])

    span = distance(wrist, base)
    if span < .018:
        return None

    def extended(pip, end):
        if not pip or not end:
            return None
        return distance(wrist, end) > distance(wrist, pip) + .17 * span

    fingers = [extended(pip, end) for pip, end in zip(others[::2], others[1::2])]
    index = extended(index_pip, tip)
    kind, focus = "hand", tip
    if thumb and distance(thumb, tip) < span * .31:
        kind, focus = "pinch", [(a + b) / 2 for a, b in zip(thumb, tip)]
    elif index and fingers.count(False) >= 2 and True not in fingers:
        kind = "point"
    elif index and fingers.count(True) >= 2:
        kind, focus = "palm", [(a + 2 * b) / 3 for a, b in zip(wrist, base)]
    return {"kind": kind, "wrist": wrist, "point": [*focus, tip[0] - index_pip[0], tip[1] - index_pip[1]]}


def track_hands(samples, width, height):
    """Match up to two hands by wrist distance and suppress short pose flicker."""
    aspect = width / height
    tracks = []
    for sample in samples:
        frame = sample["frame"]
        poses = [pose for points in sample["hands"] if (pose := hand_pose(points, aspect))]
        active = [i for i, track in enumerate(tracks) if frame - track[-1]["frame"] <= 6]
        pairs = []
        for i, j in itertools.product(active, range(len(poses))):
            x, y = tracks[i][-1]["wrist"]
            u, v = poses[j]["wrist"]
            distance = math.hypot((x - u) * aspect, y - v)
            if distance < .14:
                pairs.append((distance, i, j))
        used, assigned = set(), {}
        for _, i, j in sorted(pairs):
            if i not in used and j not in assigned:
                used.add(i)
                assigned[j] = i
        for j, pose in enumerate(poses):
            if j not in assigned:
                assigned[j] = len(tracks)
                tracks.append([])
            tracks[assigned[j]].append({**pose, "frame": frame})

    gestures, paths = [], []
    for identity, track in enumerate(tracks):
        if len(track) < 3:
            continue
        paths.append([[p["frame"], *[round(v, 4) for v in p["wrist"]]] for p in track])
        labels = [p["kind"] for p in track]
        for i in range(1, len(track) - 1):
            if track[i - 1]["kind"] == track[i + 1]["kind"]:
                labels[i] = track[i - 1]["kind"]
        for kind, indices in itertools.groupby(range(len(track)), key=labels.__getitem__):
            group = [track[i] for i in indices if track[i]["kind"] == kind]
            if kind not in GESTURES or len(group) < 3:
                continue
            points = []
            for i, pose in enumerate(group):
                prev, current, following = group[max(i - 1, 0)]["point"], pose["point"], group[min(i + 1, len(group) - 1)]["point"]
                smooth = [round((a + 4 * b + c) / 6, 5) for a, b, c in zip(prev, current, following)]
                points.append([pose["frame"], *smooth])
            gestures.append({"hand": identity, "kind": kind, "start": points[0][0],
                             "end": points[-1][0] + 2, "points": points})
    return {"gestures": sorted(gestures, key=lambda g: g["start"]), "wrists": paths}


def analyze(folder, temp, metadata, stopped, process_changed, report_progress):
    """Pipe masks directly into the encoder, keeping both channels in one seekable video."""
    if not available():
        raise ValueError("本机抠像和手势追踪需要 macOS 12 或更高版本。")
    source = folder / "host.mp4"
    w, h, frames = metadata["width"], metadata["height"], metadata["frames"]
    mw, mh = 2 * math.ceil(w / 4), 2 * math.ceil(h / 4)
    destination = temp / "portrait.mp4"
    swift = Path(__file__).with_name("recording-effects.swift")
    encode = ["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(source),
              "-f", "image2pipe", "-framerate", str(FPS), "-vcodec", "pgm", "-i", "pipe:0",
              "-filter_complex", f"[1:v]scale={mw}:{mh}:flags=bicubic:out_range=tv,format=yuv420p,"
              f"pad={mw}:{h}:0:0:black,setsar=1[mask];[0:v][mask]hstack=inputs=2:shortest=1[v]",
              "-map", "[v]", "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast",
              "-threads", "4", "-crf", "16", "-g", str(FPS), "-movflags", "+faststart", str(destination)]
    log_path = temp / "analysis.log"
    with log_path.open("wb") as log:
        children = []
        try:
            vision = subprocess.Popen(["swift", str(swift), str(source), str(temp)], stdout=subprocess.PIPE, stderr=log)
            children.append(vision)
            process_changed(vision)
            encoder = subprocess.Popen(encode, stdin=vision.stdout, stdout=subprocess.DEVNULL, stderr=log)
            children.append(encoder)
            vision.stdout.close()
            deadline = time.monotonic() + max(600, frames * 1.5)
            last_percent = 0
            while any(p.poll() is None for p in children):
                if stopped():
                    raise InterruptedError("录制分析已停止。")
                if time.monotonic() > deadline:
                    raise ValueError("本机抠像超时，请缩短粗剪后重试。")
                if any(p.returncode not in (None, 0) for p in children):
                    break
                try:
                    percent = min(99, int((temp / "progress").read_text()) * 100 // frames)
                    if percent > last_percent:
                        report_progress(percent)
                        last_percent = percent
                except FileNotFoundError:
                    pass
                time.sleep(.25)
            if any(p.poll() != 0 for p in children):
                failure = ValueError("人像分析失败，请检查 Swift、Vision 和 FFmpeg 环境，或继续使用原片。")
                failure.diagnostic = log_path.read_text(errors="replace")[-12000:]
                raise failure
        except FileNotFoundError as error:
            raise ValueError("请先安装 Xcode 命令行工具和 FFmpeg。") from error
        finally:
            for child in children:
                if child.poll() is None:
                    child.kill()
                child.wait()
            process_changed(None)
    poses = json.loads((temp / "poses.json").read_text())
    stream = ffprobe(destination)["streams"][0]
    if (int(stream.get("nb_frames", 0)) != frames or poses["frames"] != frames or
            stream["width"] != w + mw or stream["height"] != h):
        raise ValueError("人物蒙版与原片帧数或尺寸不一致，已保留原片。")
    tracking = track_hands(poses["samples"], w, h)
    if not poses["visible"] and not tracking["wrists"]:
        raise ValueError("没有检测到清晰的人物或手部，请检查录制素材。")
    return {"maskWidth": mw, "maskHeight": mh, "visibleFrames": poses["visible"],
            "gestureCount": len(tracking["gestures"]), "handTracks": len(tracking["wrists"])}, tracking
