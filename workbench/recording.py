"""Normalize a rough cut and validate the locally transcribed words."""
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import wave

from .contracts import normalize
from .media import FPS, ffprobe

MAX_BYTES = int(os.environ.get("VIDEO_FACTORY_RECORDING_MAX_BYTES", 1024 ** 3))
MAX_SECONDS = int(os.environ.get("VIDEO_FACTORY_RECORDING_MAX_SECONDS", 300))
MEDIA = ("host.mp4", "narration.wav", "original.wav")
VOICE_FORMATS = (".mp3", ".wav", ".m4a", ".aac", ".flac")
HOST_ZOOM_MIN, HOST_ZOOM_MAX = .40, 3.0
DEFAULT_HOST_CROP = {"x": .5, "y": .43, "zoom": .85}


def face_crop(bounds, aspect):
    left, top, right, bottom = bounds
    zoom = min(HOST_ZOOM_MAX, .83 * aspect / (bottom - top), .92 / (right - left))
    return {"x": (left + right) / 2, "y": (top + bottom) / 2, "zoom": max(HOST_ZOOM_MIN, zoom)}


def face_envelope(boxes):
    return [min(b[1] for b in boxes), min(b[2] for b in boxes),
            max(b[3] for b in boxes), max(b[4] for b in boxes)]


def host_framing_from_samples(samples, width, height):
    # Vision's rectangle follows facial features. Reserve extra room for the
    # forehead, chin and small movements between consecutive measurements.
    boxes, clipped = [], []
    for sample in samples:
        x, y, h = (sample[key] for key in ("x", "y", "height"))
        w = sample.get("width", h * height / width)
        if not (0 < w and 0 < h <= 1 and 0 <= x <= 1 and 0 <= y <= 1):
            continue
        frame = int(sample.get("frame", 0))
        if min(x - w / 2, y - h / 2, 1 - x - w / 2, 1 - y - h / 2) < -.01:
            clipped.append(frame)
        boxes.append([frame, max(0, x - .56 * w), max(0, y - .89 * h),
                      min(1, x + .56 * w), min(1, y + .60 * h)])
    bounds = face_envelope(boxes) if boxes else [0, 0, 1, 1]
    return {"crop": face_crop(bounds, width / height), "method": "vision" if boxes else "fallback",
            "faceBoxes": boxes, "clippedFrames": clipped}


def detect_host_framing(video, metadata, stopped=lambda: False, process_changed=lambda _process: None):
    samples = []
    if sys.platform == "darwin":
        script = Path(__file__).with_name("recording-framing.swift")
        try:
            output = run_local(["swift", str(script), str(video), str(metadata["frames"])],
                               45 + metadata["duration"] * .5, stopped, process_changed, "无法自动识别人物取景。")
            samples = json.loads(output)
        except ValueError:
            pass  # An unavailable detector must not prevent editing or use of manual crop.
    return host_framing_from_samples(samples, metadata["width"], metadata["height"])


class UploadTooLarge(ValueError):
    pass


def run_local(args, timeout, stopped, process_changed, message):
    try:
        with subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as process:
            process_changed(process)
            deadline = time.monotonic() + timeout if timeout is not None else None
            while True:
                if stopped() or (deadline is not None and time.monotonic() >= deadline):
                    process.kill()
                    process.communicate()
                    raise ValueError(message)
                try:
                    stdout, stderr = process.communicate(timeout=.25)
                    break
                except subprocess.TimeoutExpired:
                    continue
            if process.returncode:
                error = ValueError(message)
                error.diagnostic = stderr.decode(errors="replace")[-12000:]
                raise error
            return stdout
    except FileNotFoundError as error:
        raise ValueError(message) from error
    finally:
        process_changed(None)


def noise_floor(original, stopped, process_changed):
    # Estimate room tone from quiet 50 ms windows, excluding digital silence.
    # Continuous speech may leave no pauses, so stay well below speech level.
    filters = ("highpass=f=75,asetnsamples=n=2400:p=0,"
               "astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=RMS_level,"
               "ametadata=mode=print:key=lavfi.astats.Overall.RMS_level:file=-")
    meter = run_local(["ffmpeg", "-nostdin", "-v", "error", "-i", str(original), "-af", filters,
                       "-f", "null", "-"], None, stopped, process_changed, "本机分析录音底噪失败。")
    levels = (float(line.split(b"=")[1]) for line in meter.splitlines()
              if line.startswith(b"lavfi.astats.Overall.RMS_level="))
    levels = sorted(level for level in levels if level > -80)
    # A few isolated transients are not a reliable noise profile. Avoid
    # introducing audible pre-ringing into the silence before them.
    if len(levels) < 8:
        return -60
    quiet, speech = levels[len(levels) // 10], levels[len(levels) * 9 // 10]
    ceiling = -38 if speech - quiet >= 15 else -50
    return max(-70, min(ceiling, quiet, speech - 20))


def enhance_voice(original, narration, samples, stopped, process_changed, *, gentle=False):
    """Clean the aligned 48 kHz track, then set one gain for the entire take."""
    def process(source, filters, codec, output):
        return run_local(["ffmpeg", "-nostdin", "-v", "error", "-xerror", "-y", "-i", str(source),
                          "-af", filters, "-c:a", codec, str(output)], None, stopped, process_changed,
                         "本机人声增强失败，请检查 FFmpeg 的音频滤镜或重新导入。")

    # afftdn delays audio by two 12.5 ms hops. Flush its tail before trimming
    # the delay so the last syllable and the original word times survive.
    floor = noise_floor(original, stopped, process_changed)
    # Quiet, already mastered uploads need neither a second noise gate nor
    # a presence boost. Tame short bursts of sibilance without muting consonants.
    denoise = (
        f"apad=pad_len=1200,afftdn=nr={7 if gentle else 12}:nf={floor:.2f}:gs=5,"
        "atrim=start_sample=1200,asetpts=PTS-STARTPTS,"
    )
    if gentle:
        if floor <= -58:
            denoise = ""
        tone = (
            "highshelf=f=9000:g=-4,"
            "adynamicequalizer=mode=cutabove:dfrequency=10500:dqfactor=1:threshold=0.012:"
            "tfrequency=7800:tqfactor=0.7:tftype=highshelf:attack=3:release=65:ratio=4:range=6,"
            "acompressor=threshold=0.20:ratio=1.35:attack=15:release=125,"
        )
    else:
        tone = (
            "equalizer=f=280:t=q:w=1:g=-1.5,equalizer=f=3300:t=q:w=0.9:g=2,"
            "highshelf=f=9000:g=1,"
            "acompressor=threshold=0.125:ratio=2:attack=12:release=140,"
        )
    filters = (
        f"aformat=sample_fmts=fltp,highpass=f=75,{denoise}{tone}"
        "ebur128=metadata=1,ametadata=mode=print:key=lavfi.r128.I:file=-"
    )
    with tempfile.TemporaryDirectory(dir=narration.parent) as directory:
        cleaned = Path(directory) / "cleaned.wav"
        meter = process(original, filters, "pcm_f32le", cleaned)
        levels = [float(line.split(b"=")[1]) for line in meter.splitlines() if line.startswith(b"lavfi.r128.I=")]
        # Silence and takes shorter than the EBU measurement window have no
        # useful reading. Bound boosts to avoid bringing room noise back up.
        loudness = levels[-1] if levels else None
        gain = min(8, -16 - loudness) if loudness is not None and loudness > -45 else 0
        process(cleaned, f"volume={gain:.3f}dB,alimiter=limit=0.84:level=false:latency=true,"
                f"apad,atrim=end_sample={samples}", "pcm_s16le", narration)


def decode_voice(source, original, stopped, process_changed):
    invalid = "无法读取口播音轨，请检查文件是否包含可播放的声音。"
    run_local(["ffmpeg", "-nostdin", "-v", "error", "-xerror", "-y", "-i", str(source),
               "-map", "0:a:0", "-vn", "-ar", "48000", "-ac", "1",
               "-c:a", "pcm_s16le", str(original)], None, stopped, process_changed, invalid)
    with wave.open(str(original), "rb") as sound:
        samples = sound.getnframes()
    if not samples:
        raise ValueError(invalid)
    return samples


def prepare_voice(source, destination, stopped, process_changed):
    original = destination / "narration-original.wav"
    samples = decode_voice(source, original, stopped, process_changed)
    duration = samples / 48000
    enhance_voice(original, destination / "narration.wav", samples, stopped, process_changed)
    return duration


def prepare(source, destination, stopped, process_changed):
    def run(args, message, timeout=600):
        return run_local(args, timeout, stopped, process_changed, message)

    invalid = "无法解码粗剪。请检查文件，或从剪辑软件重新导出 MP4/MOV。"
    info = json.loads(run(["ffprobe", "-v", "error", "-show_streams", "-show_format",
                           "-of", "json", str(source)], invalid, 30))
    format_info = info.get("format", {})
    if "mov" not in format_info.get("format_name", "").split(","):
        raise ValueError("请选择 MP4 或 MOV 粗剪。")
    video = next((s for s in info["streams"] if s["codec_type"] == "video"
                  and not s.get("disposition", {}).get("attached_pic")), None)
    audio = next((s for s in info["streams"] if s["codec_type"] == "audio"), None)
    if video is None or audio is None:
        raise ValueError("粗剪必须包含画面和原声音轨，请检查导出设置。")
    rotation = next((s["rotation"] for s in video.get("side_data_list", []) if "rotation" in s),
                    video.get("tags", {}).get("rotate", 0))
    width, height = video["width"], video["height"]
    if abs(round(float(rotation))) % 180 == 90:
        width, height = height, width
    if width >= height:
        raise ValueError("粗剪显示方向须为竖屏，请旋转或重新裁成竖屏后导入。")
    duration = float(format_info.get("duration", 0))
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError(invalid)
    if duration > MAX_SECONDS:
        raise ValueError(f"粗剪超过 {MAX_SECONDS} 秒，请在剪辑软件里缩短后导入。")
    frames = math.ceil(duration * FPS)
    video_filter = (f"[0:{video['index']}]fps={FPS}:start_time=0:round=near,"
                    "scale=1080:1920:force_original_aspect_ratio=decrease:force_divisible_by=2,"
                    f"setsar=1,tpad=stop_mode=clone:stop={frames},trim=end_frame={frames}[v]")
    samples = frames * (48000 // FPS)
    audio_filter = (f"[0:{audio['index']}]aresample=48000:async=1000:first_pts=0,"
                    f"apad,atrim=end_sample={samples}[a]")
    host, narration, original = (destination / name for name in MEDIA)
    run(["ffmpeg", "-nostdin", "-v", "error", "-xerror", "-y", "-copyts", "-start_at_zero",
         "-i", str(source), "-filter_complex", f"{video_filter};{audio_filter}",
         "-map", "[v]", "-an", "-c:v", "libx264", "-threads", "4", "-preset", "veryfast", "-crf", "19",
         "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(host),
         "-map", "[a]", "-vn", "-c:a", "pcm_s16le", str(original)], invalid)
    enhance_voice(original, narration, samples, stopped, process_changed)
    picture = ffprobe(host)["streams"][0]
    with wave.open(str(narration), "rb") as sound:
        if (int(picture["nb_frames"]) != frames or sound.getframerate() != 48000
                or sound.getnframes() != samples):
            raise ValueError("音画未能统一到节目帧边界，请重新导出粗剪。")
    metadata = {"frames": frames, "fps": FPS, "duration": frames / FPS,
                "width": picture["width"], "height": picture["height"],
                "sourceWidth": width, "sourceHeight": height, "rotation": rotation,
                "sourceVideoStart": video.get("start_time"), "sourceAudioStart": audio.get("start_time"),
                "hasAudio": True, "voiceEnhanced": True}
    return {**metadata, "hostFraming": detect_host_framing(host, metadata, stopped, process_changed)}


def transcribe(narration, temp, stopped, process_changed, default_python=None, *, timeout=1800):
    audio = temp / "asr.wav"
    run_local(["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(narration), "-ac", "1", "-ar",
               "16000", str(audio)], None if timeout is None else 60, stopped, process_changed, "无法准备转写音频，请重新上传素材。")
    python = os.environ.get("VIDEO_FACTORY_ASR_PYTHON") or default_python or sys.executable
    output = run_local([str(python), str(Path(__file__).with_name("recording_asr.py")), str(audio)],
                       timeout, stopped, process_changed,
                       "本机转写失败。请检查 faster-whisper 环境和模型下载，再重试转写。")
    return json.loads(output)


def asr_segments(result):
    segments = []
    previous = None
    for segment in result.get("simplifiedSegments", result["segments"]):
        words = []
        for word in segment["words"]:
            if normalize(word["text"]):
                previous = dict(word)
                words.append(previous)
            elif previous and word["text"].strip():
                previous["text"] += word["text"]
        if words:
            segments.append({"words": words})
    return segments


def repair_zero_duration_words(segments):
    """Give zero-duration ASR words up to 100 ms of available preceding space."""
    previous_end = 0
    for segment in segments:
        for word in segment["words"]:
            begin, end = word["begin_time"], word["end_time"]
            if type(begin) is int and type(end) is int and begin == end and previous_end < begin:
                word["begin_time"] = max(previous_end, begin - 100)
            previous_end = end
    return segments


def validate_segments(segments, duration_ms, *, complete=False, silences=()):
    if not isinstance(segments, list) or not 1 <= len(segments) <= 3000:
        raise ValueError("请提供至少一个带词戳的实录段落。")
    clean, ids = [], set()
    previous_end = 0
    for index, segment in enumerate(segments, 1):
        raw_words = segment.get("words") if isinstance(segment, dict) else None
        if not isinstance(raw_words, list) or not raw_words:
            raise ValueError(f"第 {index} 段需要带时间的词项。")
        words = []
        for word_index, word in enumerate(raw_words, 1):
            message = f"第 {index} 段第 {word_index} 词"
            if not isinstance(word, dict):
                raise ValueError(f"{message}格式错误。")
            identity, label = word.get("id"), word.get("text")
            begin, end = word.get("begin_time"), word.get("end_time")
            if not isinstance(identity, str) or not identity or len(identity) > 80 or identity in ids:
                raise ValueError(f"{message}的 ID 缺失或重复。")
            if not isinstance(label, str) or not normalize(label) or len(label) > 120 or "\0" in label:
                raise ValueError(f"{message}需要有效文字。标点可附在相邻词上。")
            if type(begin) is not int or type(end) is not int:
                raise ValueError(f"{message}的起止时间须为整数毫秒。")
            if complete and not previous_end <= begin < end <= duration_ms:
                raise ValueError(f"{message}（{label.strip()}，{begin} 毫秒）的起止时间倒序、重叠或超界，请校正。")
            ids.add(identity)
            previous_end = end
            words.append({"id": identity, "text": label, "begin_time": begin, "end_time": end})
        clean.append({"id": str(index), "text": "".join(w["text"] for w in words).strip(),
                      "start": words[0]["begin_time"], "end": words[-1]["end_time"], "words": words})
    if not isinstance(silences, (list, tuple)) or any(
        not isinstance(span, list) or len(span) != 2 or any(type(v) is not int for v in span)
        or not 0 <= span[0] < span[1] <= duration_ms for span in silences
    ):
        raise ValueError("已核对停顿须提供节目范围内的起止毫秒。")
    if complete:
        cursor = 0
        for segment in clean:
            for word in segment["words"]:
                if word["begin_time"] - cursor > 8000 and [cursor, word["begin_time"]] not in silences:
                    raise ValueError(f"第 {segment['id']} 段附近（{cursor / 1000:.2f} 秒起）有超过 8 秒未对齐，请试听并补录词项，或确认这是停顿后标记静音。")
                cursor = word["end_time"]
        if duration_ms - cursor > 8000 and [cursor, duration_ms] not in silences:
            raise ValueError(f"{cursor / 1000:.2f} 秒后的片尾有超过 8 秒未对齐，请试听并校对或标记停顿。")
    return clean


def transcript_text(transcript):
    return "\n".join(segment["text"] for segment in transcript["segments"])
