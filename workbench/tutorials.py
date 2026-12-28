"""Spool browser recording chunks to disk and export a local tutorial."""
from contextlib import contextmanager
import fcntl
import json
import math
import re
import shutil
import subprocess
from uuid import uuid4

from .composition_media import ffmpeg

CHUNK_BYTES = 4 * 1024 * 1024
RAW = "录制素材.webm"
VIDEO = "教程.mp4"
MANIFEST = "剪辑清单.json"
FILES = {RAW, VIDEO, MANIFEST}


class Tutorials:
    def __init__(self, root):
        self.root = root

    def create(self):
        if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
            raise ValueError("录制教程前，请在本机安装 FFmpeg 和 ffprobe。")
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        folder = self.root / uuid4().hex
        folder.mkdir(mode=0o700)
        return {"id": folder.name}

    def folder(self, key):
        if not re.fullmatch(r"[0-9a-f]{32}", key) or not (self.root / key).is_dir():
            raise FileNotFoundError
        return self.root / key

    @contextmanager
    def locked(self, key):
        folder = self.folder(key)
        with (folder / ".lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            if not folder.is_dir():
                raise FileNotFoundError
            yield folder

    def append(self, key, offset, length, source):
        if offset < 0 or not 1 <= length <= CHUNK_BYTES:
            raise ValueError("录制数据块超出范围。")
        with self.locked(key) as folder:
            if (folder / MANIFEST).exists():
                raise ValueError("录制已结束。")
            with (folder / RAW).open("ab") as file:
                size = file.tell()
                if offset + length <= size:
                    return {"bytes": offset + length}
                if size != offset:
                    raise ValueError("录制数据未按顺序到达。")
                try:
                    remaining = length
                    while remaining:
                        chunk = source.read(min(remaining, 256 * 1024))
                        if not chunk:
                            raise ValueError("接收录制数据时连接中断。")
                        file.write(chunk)
                        remaining -= len(chunk)
                    file.flush()
                except Exception:
                    file.truncate(offset)
                    raise
            return {"bytes": offset + length}

    def export(self, key, data):
        def seconds(value):
            if type(value) not in (float, int) or not 0 <= value <= 365 * 86400:
                raise ValueError("录制时间无效。")
            return round(value, 3)

        chapters = data.get("chapters", [])
        if not isinstance(chapters, list) or len(chapters) > 4096:
            raise ValueError("录制章节无效。")
        markers = []
        for chapter in chapters:
            if not isinstance(chapter, dict) or not isinstance(chapter.get("label"), str):
                raise ValueError("录制章节无效。")
            markers.append({"title": chapter["label"][:120], "startSeconds": seconds(chapter.get("at"))})
        skipped = seconds(data.get("skippedSeconds", 0))
        recorded = seconds(data.get("recordedSeconds", 0))
        with self.locked(key) as folder:
            manifest = folder / MANIFEST
            if manifest.exists():
                return json.loads(manifest.read_text(encoding="utf-8"))
            source = folder / RAW
            if not source.exists() or not source.stat().st_size:
                raise ValueError("这次没有录到可导出的画面。")
            temporary = folder / ".export.mp4"
            try:
                picture = "fps=30,scale=ceil(iw/2)*2:ceil(ih/2)*2,format=yuv420p"
                sync = []
                if recorded:
                    # Tab capture sends frames on changes. Keep the last frame through the end of narration.
                    picture += f",tpad=stop_mode=clone:stop_duration={recorded}"
                    sync = ["-af", "apad", "-t", str(recorded)]
                ffmpeg("-protocol_whitelist", "file", "-f", "matroska", "-i", source,
                       "-map", "0:v:0", "-map", "0:a:0?", "-vf", picture, *sync,
                       "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-threads", "4",
                       "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", temporary)
                duration = float(subprocess.check_output([
                    "ffprobe", "-v", "error", "-show_entries", "format=duration",
                    "-of", "default=noprint_wrappers=1:nokey=1", str(temporary)
                ], timeout=30, stderr=subprocess.PIPE))
                if not math.isfinite(duration) or duration <= 0:
                    raise ValueError("这次没有录到可导出的画面。")
                temporary.replace(folder / VIDEO)
            finally:
                temporary.unlink(missing_ok=True)
            result = {
                "format": "VidFlow tutorial v2",
                "file": VIDEO,
                "durationSeconds": round(duration, 3),
                "skippedSeconds": skipped,
                "chapters": [marker for marker in markers if marker["startSeconds"] < duration],
            }
            pending = folder / ".manifest.json"
            pending.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
            pending.replace(manifest)
            return result

    def file(self, key, name):
        if name not in FILES:
            raise FileNotFoundError
        return self.folder(key) / name

    def delete(self, key):
        with self.locked(key) as folder:
            shutil.rmtree(folder)
        return {"deleted": True}
