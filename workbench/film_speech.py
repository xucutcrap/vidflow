"""Pace cached synthesized speech without altering the original recordings."""

import hashlib
import json
import re
import tempfile
import wave
from array import array
from itertools import groupby
from pathlib import Path

from . import skill_engine as engine


PACING = "paced-v2"


# Match whole Latin tokens even when they touch Chinese characters. Do not
# replace AI inside a product name, or apply a second rule to a replacement.
TERM = re.compile(r"[A-Za-z][A-Za-z0-9]*|〇")
SUGGESTIONS = {"〇": "零", "AI": "A I", "GPT": "G P T", "ChatGPT": "Chat G P T",
               "OpenAI": "Open A I", "API": "A P I", "LLM": "L L M"}


def readings(values):
    if not isinstance(values, dict) or len(values) > 500 or any(
        not TERM.fullmatch(word) or len(word) > 100 or not isinstance(value, str)
        or not value.strip() or len(value) > 100 or not value.isprintable()
        for word, value in values.items()
    ):
        raise ValueError("请为英文单词或数字填写 1–100 个可朗读字符，每个项目最多 500 条")
    return {word: value.strip() for word, value in values.items() if word != value.strip()}


def spoken(project, text):
    rules = project.get("pronunciations")
    if not rules:
        return text
    return TERM.sub(lambda match: rules.get(match[0], match[0]), text)


def voice_path(folder, project, text):
    return engine.speech_path(folder, project["voiceConfig"], spoken(project, text))


def can_revoice(p, rules=None):
    if not (p.get("status") == "review" and p.get("review") == "board" and p.get("model")
            and p.get("voiceConfig") and p.get("speechTiming") == PACING and not p.get("trial")
            and p["tracks"]["voice"] and not p["tracks"].get("voiceFile") and p.get("boardOutline")
            and len(p["shots"]) == len(p["boardOutline"])):
        return False
    # Retiming needs the original cue order. Avoid overwriting edits to text,
    # cut boundaries or shot lengths in a manually rearranged timeline.
    from .skill_session import timeline
    _, frames = timeline(p, None)
    for board, shot in zip(p["boardOutline"], p["shots"]):
        start, end = board["start"] - 1, board["end"]
        fps = p["spec"]["fps"]
        cuts = engine.caption_cues(shot, fps)
        if len(cuts) != end - start or round(shot["duration"] * fps) != sum(frames[start:end]):
            return False
        offset = 0
        for i, (at, text) in enumerate(cuts, start):
            original = p["script"][i]["text"]
            # A caption-only correction of 〇 to 零 keeps the original cue boundaries.
            if original != text:
                if original.replace("〇", "零") != text:
                    return False
                if rules is not None and spoken({"pronunciations": rules}, original) != text:
                    return False
            if round(at * fps) != offset:
                return False
            offset += frames[i]
    return True


def _compact(samples, rate, text):
    """Shorten only sustained quiet regions in synthesized mono PCM."""
    # 5 ms envelopes follow soft consonants. Estimate the noise floor per clip,
    # capping the gate to avoid treating quiet syllables as silence.
    window = max(1, round(rate * .005))
    levels = [sum(map(abs, samples[i:i+window])) / window for i in range(0, len(samples), window)]
    if not levels or max(levels) <= 4:
        raise ValueError("配音整句无声，请检查配音结果")
    ordered = sorted(levels)
    floor = ordered[len(ordered) // 10]
    voice = ordered[len(ordered) * 9 // 10]
    gate = max(4, min(90, max(3 * floor, .012 * voice), .04 * max(levels)))
    spans = []
    for quiet, group in groupby(enumerate(levels), key=lambda item: item[1] <= gate):
        first = next(group)[0]
        stop = first + 1 + sum(1 for _ in group)
        spans.append((quiet, first * window, min(len(samples), stop * window)))
    start = max(0, spans[0][2] - round(.020 * rate)) if spans[0][0] else 0
    end = min(len(samples), spans[-1][1] + round(.030 * rate)) if spans[-1][0] else len(samples)
    out = array("h")
    cursor = start
    for quiet, left, right in spans[1:-1]:
        if not quiet or right - left <= round(.190 * rate):
            continue
        # Leave both transitions intact and overlap only the quiet middle.
        keep = round(.130 * rate)
        fade = window
        a = left + (keep - fade) // 2
        b = a + right - left - keep
        out.extend(samples[cursor:a])
        out.extend(round((samples[a+i] * (fade-i) + samples[b+i] * i) / fade) for i in range(fade))
        cursor = b + fade
    out.extend(samples[cursor:end])
    # A punctuation budget includes the preserved tail. Do not add a fixed
    # pause on top of the provider's padding or the frame rounding allowance.
    ending = text.rstrip().rstrip("”’」』）》)\"'")
    tail = .150 if ending.endswith(('。', '！', '？', '!', '?', '.', '…')) else (
        .075 if ending.endswith(('，', '、', '：', '；', ',', ';', ':')) else .040)
    retained = end - spans[-1][1] if spans[-1][0] else 0
    padding = max(round(tail * rate) - retained, round(.32 * rate) - len(out))
    return out.tobytes() + bytes(2 * padding)


def paced(path, text, version=PACING):
    """Keep old projects on the exact PCM used for their original timeline."""
    if version not in ("paced-v1", PACING):
        raise ValueError("未知的旁白节奏版本")
    target = path.parent / version / path.name
    if target.is_file():
        return target
    try:
        with wave.open(str(path), "rb") as src:
            if src.getsampwidth() != 2 or src.getnchannels() != 1:
                if version == PACING:
                    raise ValueError("配音需要单声道 16 位 WAV")
                return path
            params = src.getparams()
            samples = array("h", src.readframes(src.getnframes()))
    except (EOFError, wave.Error) as exc:
        if version == PACING:
            raise ValueError("配音文件不完整") from exc
        return path
    if version == PACING:
        pcm = _compact(samples, params.framerate, text)
    else:
        pcm = _legacy(samples, params.framerate, text)
        if pcm is None:
            return path
    target.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        dest = Path(tmp) / "voice.wav"
        with wave.open(str(dest), "wb") as out:
            out.setparams(params)
            out.writeframes(pcm)
        dest.replace(target)
    return target


def _legacy(samples, rate, text):
    # The provider pads both ends with ~350 ms of PCM silence. Use a very
    # low threshold and keep safety margins even around quiet consonants.
    start = next((i for i, value in enumerate(samples) if abs(value) > 4), None)
    if start is None:
        return None
    end = len(samples) - next(i for i, value in enumerate(reversed(samples)) if abs(value) > 4)
    start = max(0, start - round(.045 * rate))
    end = min(len(samples), end + round(.055 * rate))
    ending = text.rstrip().rstrip('”’」』）)')
    hold = .18 if ending.endswith(('。', '！', '？', '!', '?', '…')) else (
        .075 if ending.endswith(('，', '、', '：', '；', ',', ';', ':')) else .015)
    pause = max(round(rate * hold), round(.32 * rate) - (end - start))
    return samples[start:end].tobytes() + bytes(2 * pause)


def clip(folder, project, text):
    path = voice_path(folder, project, text)
    if project.get("speechTiming"):
        path = paced(path, text, project["speechTiming"])
    if project["tracks"].get("voiceEnhanced"):
        return engine.cached_audio(folder, path, f"{path.parent.name}-{path.stem}", True)
    return path


def audition(folder, p):
    """One PCM stream for gapless listening. The browser applies playbackRate once."""
    paths = [clip(folder, p, line["text"]) for line in p["script"]]
    key = hashlib.sha256(json.dumps([str(path.relative_to(folder)) for path in paths]).encode()).hexdigest()[:24]
    target = folder / "speech" / f"read-{key}.wav"
    if target.exists():
        return target
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        dest = Path(tmp) / "read.wav"
        with wave.open(str(dest), "wb") as out:
            for i, path in enumerate(paths):
                with wave.open(str(path), "rb") as src:
                    if i == 0:
                        params = src.getparams()
                        out.setparams(params)
                    elif src.getparams()[:3] != params[:3]:
                        raise ValueError("旁白音频格式不一致")
                    out.writeframesraw(src.readframes(src.getnframes()))
        dest.replace(target)
    return target


def pace_draft(folder, p):
    """Re-time a previously drawn, unedited draft without invalidating paid prompts."""
    from .skill_session import timeline
    p["speechTiming"] = PACING
    fps = p["spec"]["fps"]
    for line in p["script"]:
        line["duration"] = engine.speech_duration(clip(folder, p, line["text"])) / p["speed"]
    lines, frames = timeline(p, None)
    for i, board in enumerate(p["boardOutline"]):
        first = board["start"] - 1
        lengths = frames[first:board["end"]]
        board["duration"] = sum(lengths) / fps
        if i >= len(p["shots"]):
            continue
        shot = p["shots"][i]
        cuts = shot["cinema"]
        old = [cut["frame"] for cut in cuts] + [round(shot["duration"] * fps)]
        new = [0]
        for cut, length in zip(cuts, lengths, strict=True):
            cut["frame"] = new[-1]
            new.append(new[-1] + length)
        # Preserve each effect's position within its own camera cut.
        for event in shot.get("fx", []):
            at = event[0] * fps
            j = max(k for k, frame in enumerate(old[:-1]) if frame <= at)
            event[0] = (new[j] + (at - old[j]) * lengths[j] / (old[j+1] - old[j])) / fps
        shot.update(duration=board["duration"], offset=lines[first]["offset"])
