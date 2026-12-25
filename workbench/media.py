"""CosyVoice input, caption/scene alignment and local MP4 packaging."""
import base64
import difflib
import io
import json
import math
import os
import re
import subprocess
import wave
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from . import usage
from .contracts import normalize
from .tls import tls_context

FPS = 30
VOICE = "longanzhi_v3"
MODEL = "cosyvoice-v3-flash"
TTS_URL = "https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer"
DEFAULT_KEY_FILE = Path("~/.config/video-factory/dashscope.key")


def synthesize(narration, model=MODEL, voice=VOICE, key_file=None):
    key = ""
    if key_file is not None:
        try:
            key = Path(key_file).read_text(encoding="utf-8").strip()
        except FileNotFoundError:
            pass
    if not key:
        key = os.getenv("DASHSCOPE_API_KEY", "").strip()
    if not key:
        configured = os.getenv("VIDEO_FACTORY_DASHSCOPE_KEY_FILE")
        key_file = (Path(configured) if configured else DEFAULT_KEY_FILE).expanduser()
        try:
            key = key_file.read_text().strip()
        except FileNotFoundError:
            pass
    if not key:
        raise ValueError("配音缺少百炼凭据。启动服务前设置 DASHSCOPE_API_KEY 或 VIDEO_FACTORY_DASHSCOPE_KEY_FILE，再重试此步骤。")
    payload = {"model": model, "input": {"text": narration, "voice": voice, "format": "wav",
                                         "sample_rate": 24000, "word_timestamp_enabled": True}}
    request = Request(TTS_URL, data=json.dumps(payload).encode(), headers={
        "Authorization": f"Bearer {key}", "Content-Type": "application/json",
        "X-DashScope-SSE": "enable",
    })
    try:
        with usage.remote("语音合成", TTS_URL, model, characters=len(narration)) as call:
            with urlopen(request, timeout=100, context=tls_context()) as response:
                events = [json.loads(line[5:]) for line in response if line.startswith(b"data:") and line[5:].strip() != b"[DONE]"]
            for event in events:
                usage.response(call, event)
            if not any((event.get("output") or {}).get("finish_reason") == "stop" for event in events):
                raise ValueError("配音服务未返回完成状态。")
    except HTTPError as error:
        raise ValueError(f"百炼配音请求返回 HTTP {error.code}。请检查本机配音配置。") from error
    outputs = [event.get("output") or {} for event in events]
    final = next((event for event in events if (event.get("output") or {}).get("finish_reason") == "stop"), None)
    if not final:
        raise ValueError("配音服务未返回完成状态。")
    words = [word for output in outputs for word in (output.get("sentence") or {}).get("words", [])]
    if not words:
        raise ValueError("配音服务未返回词级时间戳。")
    audio = b"".join(base64.b64decode((output.get("audio") or {}).get("data") or "") for output in outputs)
    if not audio:
        media_url = (final["output"].get("audio") or {}).get("url") or ""
        if not media_url.startswith("https://"):
            raise ValueError("配音服务返回了无效的下载地址。")
        with urlopen(media_url, timeout=35, context=tls_context()) as response:
            audio = response.read()
    # Streamed WAV can advertise a placeholder data length. Rewrite it from the received PCM.
    normalized = io.BytesIO()
    try:
        with wave.open(io.BytesIO(audio), "rb") as source:
            pcm = source.readframes(len(audio) // (source.getnchannels() * source.getsampwidth()))
            if not pcm:
                raise wave.Error("empty audio")
            with wave.open(normalized, "wb") as output:
                output.setparams(source.getparams())
                output.writeframes(pcm)
    except (wave.Error, EOFError) as error:
        raise ValueError("配音服务未返回有效 WAV。") from error
    return normalized.getvalue(), {"words": words, "request_id": final.get("request_id"), "voice": voice, "model": model}


def ffprobe(path):
    return json.loads(subprocess.check_output(["ffprobe", "-v", "error", "-show_streams",
                                               "-show_format", "-of", "json", str(path)]))


def matches_spoken_number(digits, spoken):
    chinese_digits = "零一二三四五六七八九"
    spoken = spoken.replace("两", "二").replace("〇", "零").replace("幺", "一")
    if spoken.replace("点", "") == digits.translate(str.maketrans("0123456789", chinese_digits)):
        return True
    if len(digits) > 4 or digits.startswith("0"):
        return False
    reading = ""
    for digit, unit in zip(digits, ("千", "百", "十", "")[-len(digits):]):
        if digit == "0":
            if not reading.endswith("零"):
                reading += "零"
        else:
            reading += chinese_digits[int(digit)] + unit
    reading = reading.rstrip("零")
    return spoken == reading or (reading.startswith("一十") and spoken == reading[1:])


# Keep complete ASR tokens and the most common numerical and quoted names
# together. A long indivisible token wins over an arbitrary character count.
_CAPTION_TOKEN = re.compile(
    r"《[^》\n]+》|「[^」\n]+」|“[^”\n]+”|"
    r"\d+(?:[.,:，]\d+)*(?:\s*(?:%|％|°C|℃|公里|千米|平方米|毫秒|分钟|小时|公斤|万元|亿元|秒|元|年|月|日|万|亿|倍|帧|[a-zA-Z]+))?|"
    r"[A-Za-z][A-Za-z0-9]*(?:[-.+_/][A-Za-z0-9]+)*(?:\s+[A-Z][A-Za-z0-9]+)*")


def caption_ranges(text, boundaries=None, width=23):
    allowed = set(boundaries if boundaries is not None else range(1, len(text)+1))
    for match in _CAPTION_TOKEN.finditer(text):
        if match.end()-match.start() <= width or match.group()[0] not in "《「“":
            allowed.difference_update(range(match.start()+1, match.end()))
    start = 0
    choices = sorted(allowed | {len(text)})
    while len(text) - start > width:
        candidates = [n for n in choices if start < n <= start + width]
        if not candidates:
            end = next(n for n in choices if n > start)
        else:
            def score(n):
                before, after = text[n-1], text[n]
                bonus = 6 if before in "、：，,。！？ " else 3 if after in "但而让将把当在从或与及" else 0
                return n + bonus - (5 if len(text)-n < 4 or after in "。？！、，；”》」" else 0)
            end = max(candidates, key=score)
        yield start, end
        start = end
    if start < len(text):
        yield start, len(text)


def speech_clock(narration, raw_words, duration, *, program_frames=None):
    """Map script offsets to speech, including repeated streaming updates and spoken numbers."""
    unique = {}
    for word in raw_words:
        start = float(word["begin_time"]) / 1000
        end = float(word["end_time"]) / 1000
        term = normalize(word["text"])
        if not term or not 0 <= start < end <= duration + .18:
            continue
        key = (start, word.get("begin_index", -1))
        if key not in unique or (len(term), end) > (len(unique[key][0]), unique[key][1]):
            unique[key] = (term, min(end, duration))
    spoken, starts, ends = [], [], []
    for (start, _), (term, end) in sorted(unique.items()):
        for index, char in enumerate(term):
            spoken.append(char)
            starts.append(start if program_frames is not None else start + (end - start) * index / len(term))
            ends.append(end if program_frames is not None else start + (end - start) * (index + 1) / len(term))
    target = normalize(narration)
    spoken_text = "".join(spoken)
    matches = difflib.SequenceMatcher(None, target, spoken_text, autojunk=False)
    mapping = {}
    percentages = {len(normalize(narration[:match.start()])): match.group(1)
                   for match in re.finditer(r"([0-9]+)\s*[%％]", narration)}
    for operation, a, end_a, b, end_b in matches.get_opcodes():
        if operation == "equal":
            mapping.update((a + index, (b + index, b + index)) for index in range(end_a - a))
        elif operation == "replace" and re.fullmatch(r"[0-9]+", digits := target[a:end_a]):
            reading = spoken_text[b:end_b]
            if percentages.get(a) == digits:
                reading = reading.removeprefix("百分之")
            if matches_spoken_number(digits, reading):
                count = end_a - a
                size = end_b - b
                mapping.update((a + index, (b + index * size // count,
                                            b + math.ceil((index + 1) * size / count) - 1))
                               for index in range(count))
    if len(mapping) < len(target) * .94:
        raise ValueError("配音词戳与确认稿不一致，无法可靠对齐字幕。")

    def time_at(index, ending=False, end_index=None):
        end_index = min(len(target), end_index if end_index is not None else index + 10)
        offsets = range(end_index - 1, index - 1, -1) if ending else range(index, end_index)
        for offset in offsets:
            if offset in mapping:
                first, last = mapping[offset]
                return ends[last] if ending else starts[first]
        raise ValueError("有字幕或分镜词锚无法从实际词戳定位。")

    return time_at


def build_timeline(script, scenes, raw_words, duration, *, program_frames=None, timed_captions=None):
    narration = script["narration"]
    time_at = speech_clock(narration, raw_words, duration, program_frames=program_frames)
    captions, offset = [], 0
    clauses = [] if timed_captions is not None else re.split(r"[，。！？；,!?;\n]+|(?<!\d)\.|\.(?!\d)", narration)
    directed = any(scene.get("direction") for scene in scenes)
    if directed and timed_captions is None:
        clauses = re.split(r"[。！？；!?;\n]+|(?<!\d)[.，,]|[.，,](?!\d|[A-Za-z])", narration)
    for clause in clauses:
        clause = clause.strip()
        pieces = ([clause[a:b] for a, b in caption_ranges(clause)] if directed else re.findall(r".{1,23}", clause))
        for piece in pieces:
            count = len(normalize(piece))
            if count:
                start = time_at(offset, end_index=offset + count)
                end = time_at(offset, ending=True, end_index=offset + count)
                captions.append({"start": start, "end": end + .12, "text": piece.strip()})
            offset += count
    for index, cue in enumerate(captions):
        cue["end"] = min(cue["end"], captions[index + 1]["start"] if index + 1 < len(captions) else duration)
        if cue["end"] <= cue["start"] or (index and cue["start"] < captions[index - 1]["start"]):
            raise ValueError("配音时间戳存在倒序或重叠。")
    frames = math.ceil(duration * FPS) if program_frames is None else program_frames
    shots = [{**scene, "start": 0 if index == 0 else round(time_at(scene["offset"]) * FPS)}
             for index, scene in enumerate(scenes)]
    for index, shot in enumerate(shots):
        shot["end"] = shots[index + 1]["start"] if index + 1 < len(shots) else frames
        if not 0 <= shot["start"] < shot["end"] <= frames:
            raise ValueError("分镜帧号重叠或越界。")
        if shot.get("shotType"):
            aligned_beats = []
            for beat in shot["beats"]:
                offset = beat["offset"]
                frame = shot["start"] if offset == shot["offset"] else round(
                    time_at(offset, end_index=offset + len(normalize(beat["cue"]))) * FPS)
                min_gap = 1 if directed else 10
                if (not shot["start"] <= frame <= shot["end"] - min_gap or
                        (aligned_beats and frame - aligned_beats[-1]["frame"] < min_gap)):
                    raise ValueError(f"第 {index + 1} 镜的动作来不及看清，请调整词锚或合并动作：{beat['cue']}")
                aligned_beats.append({**beat, "frame": frame})
            shot["beats"] = aligned_beats
        if shot.get("cinema"):
            aligned = []
            spoken = normalize(shot["spoken"])
            for cut_index, cut in enumerate(shot["cinema"]):
                if cut_index:
                    offset = spoken.find(normalize(cut["cue"]))
                    if offset < 1:
                        raise ValueError(f"商业片切镜词无法对齐：{cut['cue']}")
                    start = round(time_at(shot["offset"] + offset) * FPS)
                else:
                    start = shot["start"]
                if not (shot["start"] <= start < shot["end"]) or (aligned and start <= aligned[-1]["start"]):
                    raise ValueError(f"商业片切镜位置重叠或超出分镜：{cut['cue']}")
                aligned.append({**cut, "start": start})
            for cut_index, cut in enumerate(aligned):
                cut["end"] = aligned[cut_index + 1]["start"] if cut_index + 1 < len(aligned) else shot["end"]
            shot["cinema"] = aligned
    return {"title": script["title"], "fps": FPS, "frames": frames,
            "scenes": shots, "captions": captions if timed_captions is None else timed_captions}


def clip_srt(timeline):
    """A rendered excerpt starts at zero, even though preview cues use programme seconds."""
    fps = timeline["fps"]
    start = timeline.get("previewStartFrame", timeline.get("audioStart", 0)) / fps
    end = start + timeline["frames"] / fps
    return srt([dict(c, start=max(0, c["start"]-start), end=min(end, c["end"])-start)
                for c in timeline["captions"] if c["start"] < end and c["end"] > start])


def srt(captions):
    def stamp(seconds):
        ms = round(seconds * 1000)
        return f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"
    return "\n\n".join(f"{i}\n{stamp(cue['start'])} --> {stamp(cue['end'])}\n{cue['text']}"
                       for i, cue in enumerate(captions, 1)) + "\n"


def encode(picture, voice, output, frames, music=None, foley=None, commercial=False, *, dimensions=None, audio_start=0):
    duration = frames / FPS
    args = ["ffmpeg", "-v", "error", "-y", "-i", str(picture)]
    if audio_start:
        args += ["-ss", f"{audio_start / FPS:.9f}"]
    args += ["-i", str(voice)]
    if music:
        args += ["-stream_loop", "-1", "-i", str(music)]
    if foley:
        args += ["-i", str(foley)]
    voice_gain = ",volume=1.5dB" if commercial else ""
    filters = [f"[1:a]aresample=48000,aformat=channel_layouts=stereo{voice_gain},apad[v]"]
    tracks = ["[v]"]
    if music:
        fade = min(.75, duration)
        volume = .22 if commercial else .33
        filters.append(f"[2:a]aresample=48000,aformat=channel_layouts=stereo,volume={volume},afade=t=out:st={duration-fade:.6f}:d={fade:.6f}[m]")
        tracks.append("[m]")
    if foley:
        i = 3 if music else 2
        filters.append(f"[{i}:a]aresample=48000,aformat=channel_layouts=stereo[f]")
        tracks.append("[f]")
    mapping = "[v]"
    if len(tracks) > 1:
        mapping = "[a]"
        filters.append(f"{''.join(tracks)}amix=inputs={len(tracks)}:normalize=0[a]")
    if commercial:
        filters.append(f"{mapping}alimiter=limit=0.86:level=false:latency=true[master]")
        mapping = "[master]"
    args += ["-filter_complex", ";".join(filters), "-map", "0:v:0", "-map", mapping, "-c:v", "copy",
             "-c:a", "aac", "-b:a", "224k" if commercial else "160k", "-t", f"{duration:.8f}",
             "-movflags", "+faststart", str(output)]
    with usage.track("音轨合成与编码"):
        subprocess.run(args, check=True, timeout=80, capture_output=True)
    verify_output(output, dimensions, frames, duration)


@usage.timed("成片核验")
def verify_output(output, dimensions, frames, duration, *, expect_audio=True):
    streams = ffprobe(output)["streams"]
    video = next((item for item in streams if item["codec_type"] == "video"), {})
    audio = next((item for item in streams if item["codec_type"] == "audio"), {})
    audio_duration = float(audio.get("duration", 0))
    if dimensions is None:
        dimensions = (1080, 1920) if output.name.startswith("final.") else (720, 1280)
    if (video.get("codec_name") != "h264" or (audio.get("codec_name") != "aac" if expect_audio else bool(audio))
            or (video.get("width"), video.get("height")) != dimensions
            or video.get("avg_frame_rate") != f"{FPS}/1"
            or int(video.get("nb_frames", 0)) != frames
            or (expect_audio and abs(audio_duration - duration) > .06)):
        raise ValueError("导出成片的帧数或音轨未通过检查。")
    subprocess.run(["ffmpeg", "-v", "error", "-xerror", "-i", str(output), "-f", "null", "-"],
                   check=True, timeout=90, capture_output=True)
