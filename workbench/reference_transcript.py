"""Reference speech timing from installed Whisper weights or DashScope chunks."""
import base64
from bisect import bisect_right
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from . import usage
from .media import DEFAULT_KEY_FILE
from .tls import tls_context

ASR_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'
CHUNK_SECONDS = 60


class MissingASRKey(ValueError):
    """A visual-only analysis is possible without a configured speech provider."""


def local_asr_python(root):
    if not isinstance(root, (str, Path)) or not root or os.environ.get("VIDEO_FACTORY_REFERENCE_ASR") == "dashscope":
        return None
    python = Path(root) / "asr-venv/bin/python"
    model = Path(root) / "asr-small"
    if python.is_file() and all((model / name).is_file() for name in ("model.bin", "tokenizer.json", "config.json")):
        return python


def speech_timing(result, window, evidence):
    """Keep local ASR estimates distinct from picture measurements and rewrite text.

    A word spanning two intervals belongs to its onset. Never turn a chunk
    transcript into fabricated word boundaries by distributing its characters.
    """
    first, last = window
    rows = evidence["segments"]
    starts = [s["start"] for s in rows]
    clips, grouped = [], [[] for _ in rows]
    for segment in result.get("simplifiedSegments", result.get("segments", [])):
        words = []
        for word in segment["words"]:
            begin = round(max(first, first + word["begin_time"] / 1000), 6)
            end = round(min(last, first + word["end_time"] / 1000), 6)
            text = word["text"]
            if not text.strip() or begin >= last or end < begin:
                continue
            words.append([begin, end, text])
            index = bisect_right(starts, begin) - 1
            if index >= 0 and begin < rows[index]["end"]:
                grouped[index].append(words[-1])
        if words:
            clips.append({"start": words[0][0], "end": words[-1][1],
                          "text": "".join(w[2] for w in words).strip()})
    for row, words in zip(rows, grouped):
        row["speech"] = words
    evidence["speechTiming"] = {"source": "faster-whisper", "words": sum(map(len, grouped)), "estimated": True}
    return {"source": "faster-whisper", "segments": clips, "timeResolution": "word"}


@usage.timed("本机参考片词戳")
def transcribe_local(video, python, window, evidence):
    start, end = window
    with tempfile.TemporaryDirectory(prefix="vf-ref-asr-") as tmp:
        wav = Path(tmp) / "reference.wav"
        subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-ss", str(start), "-i", str(video),
                        "-t", f"{end-start:.6f}", "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "16000",
                        "-c:a", "pcm_s16le", str(wav)], check=True, capture_output=True, timeout=120)
        result = subprocess.run([str(python), str(Path(__file__).with_name("recording_asr.py")),
                                 str(wav), "--reference"], check=True, capture_output=True, timeout=max(1800, (end-start)*5),
                                env={**os.environ, "HF_HUB_OFFLINE": "1"})
        return speech_timing(json.loads(result.stdout), window, evidence)


def _key(provider):
    paths = [getattr(provider, 'dashscope_key_path', None)]
    for path in paths:
        if path and Path(path).is_file():
            key = Path(path).read_text(encoding='utf-8').strip()
            if key:
                return key
    key = os.getenv('DASHSCOPE_API_KEY', '').strip()
    if key:
        return key
    path = Path(os.getenv('VIDEO_FACTORY_DASHSCOPE_KEY_FILE') or DEFAULT_KEY_FILE).expanduser()
    if path.is_file():
        key = path.read_text(encoding='utf-8').strip()
        if key:
            return key
    # A direct DashScope text-model connection may share its key with ASR.
    public = provider.public()
    if public.get('baseUrl', '').startswith('https://dashscope.aliyuncs.com/'):
        path = getattr(provider, 'key_path', None)
        if path and Path(path).is_file():
            key = Path(path).read_text(encoding='utf-8').strip()
            if key:
                return key
    raise MissingASRKey('参考片口播转写需要百炼 API Key，请在模型设置的百炼配音处保存后重新拆解。')


def transcribe_reference(video, duration, provider, *, audio_window=None):
    if not isinstance(duration, (int, float)) or not math.isfinite(duration) or duration <= 0:
        raise ValueError('无法读取参考视频时长，不能转写口播。')
    ffmpeg = shutil.which('ffmpeg')
    if not ffmpeg:
        raise ValueError('缺少 ffmpeg，无法提取参考视频音频。')
    key = _key(provider)
    segments = []
    first, last = audio_window or (0, duration)
    for offset in range(0, math.ceil(last - first), CHUNK_SECONDS):
        start = round(first + offset, 6)
        end = min(last, start + CHUNK_SECONDS)
        try:
            with usage.track(f"提取音频 {start}–{end:g} 秒"):
                result = subprocess.run([ffmpeg, '-v', 'error', '-ss', str(start), '-i', str(video),
                                     '-t', f'{end - start:.6f}', '-map', '0:a:0', '-vn', '-ac', '1', '-ar', '16000',
                                     '-b:a', '32k', '-f', 'mp3', 'pipe:1'],
                                    capture_output=True, timeout=120, check=True)
        except (OSError, subprocess.SubprocessError) as error:
            raise ValueError('无法提取参考视频音频，请检查视频是否包含音轨。') from error
        if not result.stdout:
            raise ValueError('参考视频没有可用音轨，无法基于口播生成模板。')
        data = 'data:audio/mpeg;base64,' + base64.b64encode(result.stdout).decode('ascii')
        body = {'model': 'qwen3-asr-flash', 'messages': [{'role': 'user', 'content': [
            {'type': 'input_audio', 'input_audio': {'data': data}}]}], 'stream': False}
        req = Request(ASR_URL, data=json.dumps(body).encode(), headers={
            'Authorization': f'Bearer {key}', 'Content-Type': 'application/json',
            'User-Agent': 'video-factory/1.0'}, method='POST')
        try:
            with usage.remote(f"口播转写 {start}–{end:g} 秒", ASR_URL, body["model"], seconds=end-start) as call:
                with urlopen(req, context=tls_context(), timeout=180) as response:
                    payload = json.loads(response.read(2_000_000))
                usage.response(call, payload)
            text = payload['choices'][0]['message']['content']
            if not isinstance(text, str):
                raise ValueError('invalid response')
        except HTTPError as error:
            raise ValueError(f'百炼口播转写失败（HTTP {error.code}），请检查 API Key、模型权限和地域。') from None
        except (URLError, TimeoutError, OSError, KeyError, IndexError, TypeError, ValueError) as error:
            raise ValueError('百炼口播转写失败，请检查网络或稍后重试。') from error
        if text.strip():
            segments.append({'start': start, 'end': round(end, 6), 'text': text.strip()})
    return {'source': 'dashscope-qwen3-asr-flash', 'segments': segments,
            'timeResolution': 'chunk', 'chunkSeconds': CHUNK_SECONDS}
