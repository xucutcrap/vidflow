"""Build independent video and audio artifacts for editable compositions."""
from array import array
import hashlib
import json
import subprocess
from uuid import uuid4

from . import usage
from .media import FPS, verify_output
from .picture_cache import digest

RATE = 48000
SPF = RATE // FPS


def key(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def ffmpeg(*args):
    try:
        subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-y", *args],
                       check=True, capture_output=True, timeout=1200)
    except subprocess.SubprocessError as exc:
        raise ValueError("媒体处理失败，请检查文件编码、时长和可用磁盘空间。") from exc


def probe(path):
    try:
        data = json.loads(subprocess.check_output([
            "ffprobe", "-v", "error", "-protocol_whitelist", "file", "-format_whitelist",
            "mov,matroska,mp3,wav,flac,ogg,aac,aiff", "-show_streams", "-show_format",
            "-of", "json", str(path)], stderr=subprocess.PIPE, timeout=45))
        video = next((s for s in data["streams"] if s["codec_type"] == "video"
                      and not s.get("disposition", {}).get("attached_pic")), None)
        audio = next((s for s in data["streams"] if s["codec_type"] == "audio"), None)
        duration = float((video or audio or {}).get("duration") or data["format"]["duration"])
        if not 0 < duration <= 7200:
            raise ValueError
        return video, audio, max(1, round(duration * FPS))
    except (KeyError, ValueError, TypeError, subprocess.SubprocessError) as exc:
        raise ValueError("无法读取文件，请使用有效的音视频（最长 2 小时）。") from exc


def prepare_movie(source, target):
    video, audio, frames = probe(source)
    if not video:
        raise ValueError("文件中没有视频画面。")
    # Copy exact, browser-compatible pictures. Rebuild other timelines on a 30 fps grid.
    copy = (video["codec_name"] == "h264" and video.get("pix_fmt") == "yuv420p"
            and video.get("avg_frame_rate") == video.get("r_frame_rate") == "30/1"
            and int(video.get("nb_frames", 0)) == frames and not video.get("side_data_list")
            and float(video.get("start_time", 0)) == 0)
    options = ["-c:v", "copy"] if copy else [
        "-vf", "fps=30,scale=ceil(iw/2)*2:ceil(ih/2)*2,format=yuv420p",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "18"]
    ffmpeg("-i", source, "-map", "0:V:0", "-an", *options, "-movflags", "+faststart", target)
    picture, _, frames = probe(target)
    return {"frames": frames, "width": picture["width"], "height": picture["height"],
            "fps": FPS}, bool(audio)


def mix(folder, comp, assets):
    frames = comp["canvas"]["frames"]
    active = [clip for clip in comp["clips"] if not clip["muted"]]
    if not active:
        return None
    deps = [(clip, assets[clip["asset"]]["digest"]) for clip in active]
    dest = folder / "cache" / (key(["mix-v1", frames, comp["duck"], deps]) + ".m4a")
    if dest.exists():
        return dest
    args, filters, stems = [], [], {"voice": [], "music": [], "effect": []}
    for index, clip in enumerate(active):
        asset = assets[clip["asset"]]
        name = f"c{index}"
        length = (clip["end"] - clip["start"]) * SPF
        start = clip["sourceIn"] * SPF
        source = folder / "assets" / asset["file"]
        if not source.is_file() or digest(source) != asset["digest"]:
            raise ValueError(f'素材缺失或已改变，请重新导入 {asset["name"]}')
        args += ["-i", source]
        chain = ["aresample=48000", "aformat=sample_fmts=fltp:channel_layouts=stereo",
                 f"atrim=start_sample={start}", "asetpts=PTS-STARTPTS"]
        if clip["loop"] and clip["end"] - clip["start"] > asset["frames"] - clip["sourceIn"]:
            chain.append(f'aloop=loop=-1:size={max(1, asset["samples"]-start)}')
        chain += [f"atrim=end_sample={length}", f'volume={clip["gainDb"]}dB']
        for field, mode in (("fadeIn", "in"), ("fadeOut", "out")):
            n = clip[field] * SPF
            if n:
                chain.append(f"afade=t={mode}:ss={0 if mode == 'in' else length-n}:ns={n}")
        chain += [f'adelay={clip["start"] * SPF}S:all=1', f"apad=whole_len={frames*SPF}"]
        filters.append(f"[{index}:a:0]" + ",".join(chain) + f"[{name}]")
        stems[clip["role"]].append(f"[{name}]")

    def combine(inputs, label):
        filters.append("".join(inputs) + f"amix=inputs={len(inputs)}:normalize=0[{label}]")
        return f"[{label}]"

    buses = {role: combine(inputs, role) for role, inputs in stems.items() if inputs}
    if comp["duck"] and "music" in buses and "voice" in buses:
        filters.extend(["[voice]asplit=2[lead][detect]",
                        "[music][detect]sidechaincompress=threshold=0.035:ratio=6:attack=12:release=350[ducked]"])
        buses.update(voice="[lead]", music="[ducked]")
    combine(list(buses.values()), "sum")
    filters.append(f"[sum]alimiter=limit=0.94:level=false:latency=true,atrim=end_sample={frames*SPF}[master]")
    tmp = dest.with_suffix(".partial.m4a")
    try:
        with usage.track("混音"):
            ffmpeg(*args, "-filter_complex", ";".join(filters), "-map", "[master]", "-c:a", "aac",
                   "-b:a", "224k", tmp)
        tmp.replace(dest)
    finally:
        tmp.unlink(missing_ok=True)
    return dest


def deliver(picture, audio, canvas, dest):
    tmp = dest.with_name(uuid4().hex + ".partial.mp4")
    try:
        args = ["-i", audio, "-map", "0:v:0", "-map", "1:a:0"] if audio else ["-map", "0:v:0"]
        ffmpeg("-i", picture, *args, "-c", "copy", "-movflags", "+faststart", tmp)
        verify_output(tmp, (canvas["width"], canvas["height"]), canvas["frames"],
                      canvas["frames"] / FPS, expect_audio=bool(audio))
        tmp.replace(dest)
    finally:
        tmp.unlink(missing_ok=True)


def beat_cuts(song, clip, shots):
    """Snap internal boundaries to nearby onsets, keeping shots in order."""
    length = clip["end"] - clip["start"]
    if length > 600 * FPS:
        raise ValueError("卡点分析最多支持 10 分钟。")
    pcm = array("h", subprocess.check_output([
        "ffmpeg", "-v", "error", "-ss", str(clip["sourceIn"]/FPS), "-i", str(song),
        "-t", str(length/FPS), "-ar", "6000", "-ac", "1", "-f", "s16le", "-"], timeout=90))
    power = [sum(abs(v) for v in pcm[i:i+200]) for i in range(0, len(pcm), 200)]
    peaks = [(i, p-power[i-1]) for i, p in enumerate(power) if i and p > power[i-1]*1.35]
    if not peaks:
        raise ValueError("未检测到明显节拍，请尝试另一段音乐。")
    cuts = []
    for a, b in zip(shots, shots[1:]):
        pos = a["end"] - clip["start"]
        radius = min(30, (a["end"]-a["start"])//3, (b["end"]-b["start"])//3)
        if clip["loop"]:
            pos %= len(power)
        options = [(strength/(1 + abs(i-pos)/12), i-pos) for i, strength in peaks
                   if 0 <= pos < length and abs(i-pos) <= radius]
        cuts.append(a["end"] + (max(options)[1] if options else 0))
    return cuts
