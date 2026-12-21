"""Normalize job-owned screenshots and screen recordings for deterministic playback."""
import json
import math
from pathlib import Path
import re
import subprocess

from .media import FPS, ffprobe

MAX_UPLOAD = 120 * 1024 * 1024
MAX_ASSETS = 20
ASSET_FILE = re.compile(r"[a-f0-9]{32}\.(?:png|mp4)")
INPUT_FORMATS = {".png": "png_pipe", ".jpg": "jpeg_pipe", ".jpeg": "jpeg_pipe",
                 ".webp": "webp_pipe", ".mp4": "mov", ".mov": "mov", ".webm": "matroska"}
IMAGE_FORMATS = {"png_pipe", "jpeg_pipe", "webp_pipe"}


def ingest(source, destination, asset_id, filename):
    name = Path(filename).name.strip()
    demuxer = INPUT_FORMATS.get(Path(name).suffix.lower())
    if not demuxer or len(name) > 180 or any(ord(char) < 32 for char in name):
        raise ValueError("素材须为 PNG、JPG、WebP、MP4、MOV 或 WebM，文件名最多 180 字。")
    image = demuxer in IMAGE_FORMATS
    input_args = ["-protocol_whitelist", "file", "-f", demuxer, "-i", str(source)]
    try:
        info = json.loads(subprocess.check_output(
            ["ffprobe", "-v", "error", *input_args, "-show_format", "-show_streams", "-of", "json"],
            text=True, stderr=subprocess.PIPE, timeout=15))
        stream = next(item for item in info["streams"] if item["codec_type"] == "video")
        width, height = stream["width"], stream["height"]
        if not (32 <= width <= 8192 and 32 <= height <= 8192 and width * height <= 40_000_000):
            raise ValueError("素材尺寸超出范围。")
        if not image:
            duration = float(info["format"]["duration"])
            if not .1 <= duration <= 120:
                raise ValueError("录屏长度须在 0.1–120 秒内。")
        file = asset_id + (".png" if image else ".mp4")
        target = destination / file
        filters = "scale='min(2560,iw)':'min(2560,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1"
        options = ["-frames:v", "1", "-c:v", "png", "-threads", "1"] if image else [
            "-c:v", "libx264", "-preset", "fast", "-crf", "17", "-pix_fmt", "yuv420p", "-r", str(FPS),
            "-t", "120", "-movflags", "+faststart"]
        subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-y", *input_args, "-map", "0:v:0",
                        "-an", "-sn", "-dn", "-vf", filters, *options, str(target)],
                       check=True, stderr=subprocess.PIPE, timeout=150)
        encoded = ffprobe(target)
        video = encoded["streams"][0]
        metadata = {"id": asset_id, "name": name, "file": file, "kind": "image" if image else "video",
                    "width": video["width"], "height": video["height"]}
        if not image:
            metadata["duration"] = float(encoded["format"]["duration"])
            metadata["frames"] = int(video["nb_frames"])
            if not math.isfinite(metadata["duration"]) or metadata["frames"] < 1:
                raise ValueError("录屏没有可播放画面。")
        return metadata
    except (subprocess.SubprocessError, KeyError, StopIteration, OSError, TypeError) as error:
        raise ValueError("素材无法解码，请检查文件格式或重新导出。") from error
