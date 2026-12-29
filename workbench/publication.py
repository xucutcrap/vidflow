"""Build a publication package from the approved script and the exported video."""
from collections import Counter
from functools import lru_cache
import json
import re
import subprocess
from tempfile import NamedTemporaryFile
from pathlib import Path

from .media import ffprobe

COVER_NAME = "cover.jpg"
CUSTOM_COVER_NAME = "custom-cover.jpg"
COVER_FORMATS = {
    "landscape": {"label": "横版", "ratio": "4:3", "width": 1440, "height": 1080},
    "portrait": {"label": "竖版", "ratio": "3:4", "width": 1080, "height": 1440},
}
WORD = re.compile(r"[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)*")
STOP_WORDS = {"the", "and", "with", "for", "from", "this", "that", "everyone", "latest", "news", "pro"}


def publication_copy(title, narration, url):
    compact = re.sub(r"\s+", " ", narration).strip()
    excerpt = re.split(r"(?<=[。！？!?])", compact, maxsplit=3)
    description = "".join(excerpt[:2]).strip() or title
    if len(description) > 150:
        description = description[:149].rstrip() + "…"
    words = [word.replace(".", "") for word in WORD.findall(f"{title}\n{narration}")]
    spellings = {word.lower(): word for word in reversed(words)}
    counts = Counter(word.lower() for word in words if len(word) > 2 and word.lower() not in STOP_WORDS)
    tags = [spellings[key] for key, _ in counts.most_common(3)]
    topic = re.split(r"[：:｜|，、。？！!?]", title, maxsplit=1)[0].strip()
    topic = re.sub(r"[^\w]", "", topic)
    if not tags and 2 <= len(topic) <= 14:
        tags.append(topic)
    tags.append("知识解读")
    return {"title": title, "description": f"{description}\n\n原文：{url}", "tags": tags}


@lru_cache(maxsize=64)
def video_details(video, _modified):
    probe = ffprobe(video)
    stream = next(item for item in probe["streams"] if item["codec_type"] == "video")
    return {"duration": float(probe["format"]["duration"]), "width": stream["width"], "height": stream["height"]}


def prepare_cover(folder, at):
    cover = folder / COVER_NAME
    if cover.is_file() and cover.stat().st_mtime_ns >= (folder / "final.mp4").stat().st_mtime_ns:
        return cover
    with NamedTemporaryFile(dir=folder, suffix=".jpg", delete=False) as temp:
        pending = Path(temp.name)
    try:
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", str(at), "-i", str(folder / "final.mp4"),
                        "-frames:v", "1", "-q:v", "2", str(pending)], check=True, timeout=20, capture_output=True)
        if pending.stat().st_size == 0:
            raise ValueError("无法从成片抽取封面。")
        pending.replace(cover)
    finally:
        pending.unlink(missing_ok=True)
    return cover


def format_cover(folder, style):
    return folder / f"cover-{style}.jpg"


def cover_revision(folder, path, video=None):
    try:
        revision = path.stat().st_mtime_ns
        if revision >= (video or folder / "final.mp4").stat().st_mtime_ns:
            return revision
    except FileNotFoundError:
        pass
    return None


def cover_status(folder, video=None):
    variants = {}
    latest = None
    for style in COVER_FORMATS:
        path = format_cover(folder, style)
        revision = cover_revision(folder, path, video)
        if revision is not None:
            variants[style] = str(revision)
            if latest is None or revision > latest[0]:
                latest = (revision, path, style)
    for name in (CUSTOM_COVER_NAME, COVER_NAME) if latest is None else ():
        path = folder / name
        revision = cover_revision(folder, path, video)
        if revision is not None:
            latest = (revision, path, None)
            break
    if latest is None:
        return {"cover": False, "coverKind": None, "coverRevision": None, "coverFormat": None,
                "coverVariants": variants}
    revision, path, style = latest
    return {"cover": True, "coverKind": "frame" if path.name == COVER_NAME else "custom",
            "coverRevision": str(revision), "coverFormat": style, "coverVariants": variants}


def current_cover(folder):
    status = cover_status(folder)
    if not status["cover"]:
        raise FileNotFoundError
    if status["coverFormat"]:
        return format_cover(folder, status["coverFormat"])
    return folder / (CUSTOM_COVER_NAME if status["coverKind"] == "custom" else COVER_NAME)


def approved_copy(folder, job):
    approved_file = folder / "approved.json"
    draft = json.loads(approved_file.read_text(encoding="utf-8")) if approved_file.is_file() else job.get("draft") or {}
    narration = draft.get("narration") or ""
    if job.get("productionMode") == "live_host" and job.get("approvedTranscriptRevision"):
        from .recording import transcript_text
        target = folder / "recordings" / job["recordingRevision"] / "transcripts" / f"{job['approvedTranscriptRevision']}.json"
        narration = transcript_text(json.loads(target.read_text(encoding="utf-8")))
    return draft.get("title") or job.get("sourceTitle") or "知识短片", narration


def publication_package(folder, job):
    video = folder / "final.mp4"
    timeline_file = folder / "timeline.json"
    timeline = json.loads(timeline_file.read_text(encoding="utf-8")) if timeline_file.is_file() else {}
    details = video_details(video, video.stat().st_mtime_ns)
    scenes = timeline.get("scenes", [])
    fps = timeline.get("fps", 30)
    first_end = scenes[0]["end"] / fps if scenes else details["duration"]
    status = cover_status(folder)
    if status["coverKind"] != "custom":
        try:
            prepare_cover(folder, min(2.5, first_end * .5, details["duration"] * .5))
            status = cover_status(folder)
        except (OSError, subprocess.SubprocessError, ValueError):
            pass
    title, narration = approved_copy(folder, job)
    shot_count = sum(len(scene.get("cinema", [])) or 1 for scene in scenes)
    return {"video": {**details, "sceneCount": shot_count or None}, **status,
            "coverFormats": COVER_FORMATS,
            "copy": publication_copy(title, narration, job["url"])}
