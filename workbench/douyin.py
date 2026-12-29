"""Lightweight login-free Douyin public video downloader for the local workbench.

Flow:
1. Extract a Douyin URL from raw share copywriting or a direct link.
2. Expand short links (v.douyin.com / iesdouyin.com) with SSRF checks to canonical
   https://www.douyin.com/video/<id>.
3. Open the public video page in a clean guest Chrome session via CDP
   (workbench/douyin_extract.mjs) to read metadata and direct CDN playback URLs.
   Never solves or bypasses CAPTCHAs or login walls.
4. Stream-download the original MP4 directly from the ByteDance/Douyin CDN with
   Referer: https://www.douyin.com/ and zero cookies, then probe via ffprobe.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from datetime import datetime, timezone
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import tempfile
from threading import Event, RLock
import time
from urllib.parse import parse_qs, quote, urljoin, urlsplit
from uuid import uuid4

from .article import public_destination
from . import usage
from .narration_rewrite import rewrite_narration, rewrite_parts, transcript_id
from .reference_observations import FRAME_NAME, carry_annotations
from .reference_analyzer import (
    analyze_reference_video,
    compact_profile_summary,
    merge_blueprint_edits,
    rebuild_reference_evidence,
    refine_blueprint_section,
)
from .tls import tls_context

ROOT = Path(__file__).resolve().parent.parent
EXTRACT_SCRIPT = ROOT / "workbench" / "douyin_extract.mjs"

ALLOWED_DOUYIN_HOSTS = {
    "v.douyin.com",
    "douyin.com",
    "www.douyin.com",
    "m.douyin.com",
    "iesdouyin.com",
    "www.iesdouyin.com",
}

ALLOWED_MEDIA_HOST_SUFFIXES = (
    "douyinvod.com",
    "zjcdn.com",
    "bytevcloudapi.com",
    "bytecdn.cn",
    "snssdk.com",
    "amemv.com",
    "douyin.com",
    "iesdouyin.com",
    "douyinpic.com",
    "byteimg.com",
)

CHROME_CANDIDATES = (
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
)

URL_RE = re.compile(r"https?://[^\s<>'\"`（）()【】\[\]，。！？、；：]+", re.IGNORECASE)
VIDEO_ID_PATTERNS = (
    re.compile(r"/(?:share/)?(?:video|note|slides)/(\d{8,25})(?:/|$|\?)"),
    re.compile(r"/aweme/v\d+/play/.*[?&]video_id=(\d{8,25})"),
)
MAX_DOWNLOAD_BYTES = 1_500_000_000  # 1.5 GB safety cap
MAX_COVER_BYTES = 15_000_000
MOBILE_UA = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) "
    "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1"
)
DESKTOP_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)


class DouyinError(ValueError):
    """User-facing download error with optional verification-blocked flag."""

    def __init__(self, message, *, blocked=False):
        super().__init__(message)
        self.blocked = blocked


class DownloadCancelled(Exception):
    pass


def now_ms():
    return round(time.time() * 1000)


def iso_time(value):
    return datetime.fromtimestamp(value / 1000, timezone.utc).isoformat()


def find_chrome_executable():
    env_path = os.environ.get("CHROME_PATH")
    if env_path and Path(env_path).is_file():
        return env_path
    for candidate in CHROME_CANDIDATES:
        if Path(candidate).is_file():
            return candidate
    return None


def _is_douyin_host(hostname):
    host = (hostname or "").lower().rstrip(".")
    return host in ALLOWED_DOUYIN_HOSTS


def is_allowed_media_host(hostname):
    host = (hostname or "").lower().rstrip(".")
    if not host:
        return False
    return any(host == suffix or host.endswith("." + suffix) for suffix in ALLOWED_MEDIA_HOST_SUFFIXES)


def extract_douyin_url(raw_text):
    """Extract and validate a public Douyin URL from raw share text or a link."""
    if not isinstance(raw_text, str) or not raw_text.strip():
        raise DouyinError("请粘贴抖音视频链接或分享文案。")
    text = raw_text.strip()
    if len(text) > 8000:
        raise DouyinError("输入内容过长，请只粘贴单条抖音分享文案或链接。")

    candidates = URL_RE.findall(text)
    for candidate in candidates:
        cleaned = candidate.rstrip(".,;:!?，。；：！？】）)")
        parsed = urlsplit(cleaned)
        if parsed.scheme in ("http", "https") and _is_douyin_host(parsed.hostname):
            return cleaned

    if candidates:
        raise DouyinError("目前仅支持抖音链接（v.douyin.com / douyin.com / iesdouyin.com）。")
    raise DouyinError("没有在文本中识别到抖音链接，请粘贴包含 v.douyin.com 或 douyin.com 的链接。")


def extract_video_id_from_url(url):
    """Extract numeric aweme/video ID from canonical or share Douyin URLs."""
    parsed = urlsplit(url)
    for pattern in VIDEO_ID_PATTERNS:
        match = pattern.search(parsed.path)
        if match:
            return match.group(1)
    query = parse_qs(parsed.query)
    for key in ("modal_id", "aweme_id", "item_ids", "vid"):
        values = query.get(key)
        if values and re.fullmatch(r"\d{8,25}", values[0]):
            return values[0]
    return None


def _open_pinned_connection(parsed, *, timeout=20):
    host = parsed.hostname.encode("idna").decode("ascii")
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    addresses = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    ips = list(dict.fromkeys(item[4][0] for item in addresses))
    if not public_destination(host.rstrip("."), ips, parsed.scheme):
        raise DouyinError("链接目标必须指向公开站点。")

    conn = (
        http.client.HTTPSConnection(host, port, timeout=timeout, context=tls_context())
        if parsed.scheme == "https"
        else http.client.HTTPConnection(host, port, timeout=timeout)
    )

    def connect(_address, conn_timeout, source_address):
        last_error = None
        for ip in ips:
            try:
                return socket.create_connection((ip, port), conn_timeout, source_address)
            except OSError as error:
                last_error = error
        raise last_error or OSError("无法连接到目标主机")

    conn._create_connection = connect
    return conn


def _encoded_request_target(parsed):
    path = quote(parsed.path or "/", safe="/%:@!$&'()*+,;=-._~")
    if parsed.query:
        path += "?" + quote(parsed.query, safe="=&%+/:?@!$'()*;,%-._~")
    return path


def _safe_redirect_hop(url):
    """Follow a single short-link redirect hop safely with SSRF checks."""
    parsed = urlsplit(url)
    if parsed.scheme not in ("http", "https") or not _is_douyin_host(parsed.hostname):
        raise DouyinError("链接重定向到了非抖音域名，已停止解析。")
    conn = _open_pinned_connection(parsed, timeout=15)
    try:
        conn.request("GET", _encoded_request_target(parsed), headers={"User-Agent": MOBILE_UA, "Accept": "text/html,*/*;q=0.8"})
        response = conn.getresponse()
        return response.status, response.getheader("Location")
    finally:
        conn.close()


def resolve_douyin_url(raw_text, *, resolver=None):
    """Extract URL, expand v.douyin.com short links, and return canonical video URL."""
    raw_url = extract_douyin_url(raw_text)
    video_id = extract_video_id_from_url(raw_url)
    current = raw_url
    hop_fn = resolver or _safe_redirect_hop

    if not video_id:
        for _ in range(5):
            try:
                status, location = hop_fn(current)
            except DouyinError:
                raise
            except (OSError, http.client.HTTPException) as error:
                raise DouyinError(f"解析抖音短链失败：{error}") from error
            if status in (301, 302, 303, 307, 308) and location:
                next_url = urljoin(current, location)
                parsed_next = urlsplit(next_url)
                if not _is_douyin_host(parsed_next.hostname):
                    raise DouyinError("短链跳转到了非抖音站点，无法继续解析。")
                current = next_url
                video_id = extract_video_id_from_url(current)
                if video_id:
                    break
                continue
            break

    if not video_id:
        raise DouyinError("未能从链接中解析出抖音视频 ID，请确认链接指向单个公开视频。")

    return {
        "rawUrl": raw_url,
        "resolvedUrl": current,
        "canonicalUrl": f"https://www.douyin.com/video/{video_id}",
        "videoId": video_id,
    }


def probe_video_file(path):
    """Read actual duration, width, height, fps via ffprobe."""
    info = {"duration": None, "width": None, "height": None, "fps": None, "sizeBytes": None}
    file_path = Path(path)
    if not file_path.is_file():
        return info
    info["sizeBytes"] = file_path.stat().st_size
    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        return info
    try:
        result = subprocess.run(
            [ffprobe, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(file_path)],
            check=True,
            capture_output=True,
            text=True,
            timeout=20,
        )
        data = json.loads(result.stdout)
        fmt = data.get("format") or {}
        if fmt.get("duration"):
            info["duration"] = round(float(fmt["duration"]), 2)
        for stream in data.get("streams") or []:
            if stream.get("codec_type") == "video":
                info["width"] = int(stream["width"]) if stream.get("width") else None
                info["height"] = int(stream["height"]) if stream.get("height") else None
                rate = stream.get("avg_frame_rate") or stream.get("r_frame_rate") or ""
                if "/" in rate:
                    num, den = rate.split("/", 1)
                    if float(den) > 0:
                        info["fps"] = round(float(num) / float(den), 2)
                break
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, ZeroDivisionError):
        pass
    return info


def extract_cover_frame(video_path, cover_path):
    """Extract a JPEG cover thumbnail from video.mp4 if CDN cover wasn't saved."""
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg or not Path(video_path).is_file():
        return False
    try:
        subprocess.run(
            [ffmpeg, "-v", "error", "-y", "-ss", "0.5", "-i", str(video_path), "-frames:v", "1", "-q:v", "3", str(cover_path)],
            check=True,
            capture_output=True,
            timeout=20,
        )
        return Path(cover_path).is_file() and Path(cover_path).stat().st_size > 0
    except (OSError, subprocess.SubprocessError):
        return False


def safe_filename(title, video_id):
    cleaned = re.sub(r'[\\/:*?"<>|\r\n\t]+', " ", (title or "").strip())
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .")
    if len(cleaned) > 64:
        cleaned = cleaned[:64].rstrip(" .")
    base = cleaned or f"douyin_{video_id or 'video'}"
    if video_id and video_id not in base:
        base = f"{base}_{video_id}"
    return f"{base}.mp4"


def extract_public_page_metadata(canonical_url, video_id, *, cancel_event=None, timeout=28):
    """Run workbench/douyin_extract.mjs to fetch metadata + direct CDN URLs from the public page."""
    node_bin = shutil.which("node")
    if not node_bin:
        raise DouyinError("未找到本机 Node.js，无法执行抖音公开页直链提取。")
    if not EXTRACT_SCRIPT.is_file():
        raise DouyinError("缺少提取脚本 workbench/douyin_extract.mjs。")

    proc = subprocess.Popen(
        [node_bin, str(EXTRACT_SCRIPT), canonical_url, str(video_id or ""), str(int(timeout * 1000))],
        cwd=str(ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    deadline = time.monotonic() + timeout + 10
    try:
        while proc.poll() is None:
            if cancel_event and cancel_event.is_set():
                proc.terminate()
                try:
                    proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    proc.kill()
                raise DownloadCancelled("下载已取消。")
            if time.monotonic() > deadline:
                proc.terminate()
                try:
                    proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    proc.kill()
                raise DouyinError("打开抖音公开页提取直链超时，请重试。")
            time.sleep(0.15)
        stdout, stderr = proc.communicate(timeout=3)
    finally:
        if proc.poll() is None:
            proc.kill()

    lines = [line.strip() for line in (stdout or "").splitlines() if line.strip()]
    payload = None
    for line in reversed(lines):
        if line.startswith("{") and line.endswith("}"):
            try:
                payload = json.loads(line)
                break
            except json.JSONDecodeError:
                continue

    if not payload:
        detail = (stderr or stdout or "").strip()[:240]
        raise DouyinError(f"提取抖音公开页信息失败：{detail or '未返回有效数据'}")
    if not payload.get("ok"):
        raise DouyinError(payload.get("error") or "提取抖音直链失败。", blocked=bool(payload.get("blocked")))
    if not payload.get("candidateUrls"):
        raise DouyinError("未能从抖音公开页获取到视频直链。")
    return payload


def stream_download_media(
    url,
    dest_path,
    *,
    expect_video=True,
    max_bytes=MAX_DOWNLOAD_BYTES,
    progress_cb=None,
    cancel_event=None,
    timeout=25,
):
    """Stream-download a public Douyin CDN video or cover with Referer and zero cookies."""
    current = url
    headers = {
        "Referer": "https://www.douyin.com/",
        "User-Agent": DESKTOP_UA,
        "Accept": "*/*",
        "Accept-Encoding": "identity",
    }

    for _ in range(6):
        if cancel_event and cancel_event.is_set():
            raise DownloadCancelled("下载已取消。")
        parsed = urlsplit(current)
        if parsed.scheme not in ("http", "https") or not is_allowed_media_host(parsed.hostname):
            raise DouyinError(f"拒绝下载非抖音 CDN 域名：{parsed.hostname or 'unknown'}")

        conn = _open_pinned_connection(parsed, timeout=timeout)
        try:
            conn.request("GET", _encoded_request_target(parsed), headers=headers)
            response = conn.getresponse()
            if response.status in (301, 302, 303, 307, 308):
                location = response.getheader("Location")
                response.read(0)
                if not location:
                    raise DouyinError(f"CDN 返回空重定向（HTTP {response.status}）。")
                current = urljoin(current, location)
                continue
            if response.status not in (200, 206):
                raise DouyinError(f"CDN 响应异常（HTTP {response.status}）。")

            content_type = (response.getheader("Content-Type") or "").lower()
            if expect_video and ("text/html" in content_type or "application/json" in content_type):
                raise DouyinError("CDN 返回了网页而非视频流，直链可能已失效。")

            length_header = response.getheader("Content-Length")
            total_bytes = int(length_header) if length_header and length_header.isdigit() else None
            if total_bytes and total_bytes > max_bytes:
                raise DouyinError("视频体积超过安全上限（1.5 GB），已中止下载。")

            dest = Path(dest_path)
            dest.parent.mkdir(parents=True, exist_ok=True)
            tmp_path = dest.with_suffix(dest.suffix + ".part")
            downloaded = 0
            first_chunk = b""
            last_report = 0.0

            try:
                with tmp_path.open("wb") as out:
                    while True:
                        if cancel_event and cancel_event.is_set():
                            raise DownloadCancelled("下载已取消。")
                        chunk = response.read(256 * 1024)
                        if not chunk:
                            break
                        if not first_chunk:
                            first_chunk = chunk[:64]
                            if expect_video and first_chunk.lstrip().startswith((b"<!DOCTYPE", b"<html", b"<HTML", b"{")):
                                raise DouyinError("下载内容不是有效的 MP4 视频流。")
                        downloaded += len(chunk)
                        if downloaded > max_bytes:
                            raise DouyinError("视频体积超过安全上限（1.5 GB），已中止下载。")
                        out.write(chunk)

                        if progress_cb:
                            now = time.monotonic()
                            if now - last_report >= 0.25 or (total_bytes and downloaded >= total_bytes):
                                last_report = now
                                pct = round((downloaded / total_bytes) * 100, 1) if total_bytes else None
                                progress_cb(downloaded, total_bytes, pct)

                if downloaded == 0:
                    raise DouyinError("下载到的文件为空。")
                if expect_video and b"ftyp" not in first_chunk and b"moov" not in first_chunk:
                    raise DouyinError("下载内容缺少 MP4 文件头，可能不是完整的视频流。")

                tmp_path.replace(dest)
                return {
                    "sizeBytes": downloaded,
                    "finalHost": (parsed.hostname or "").lower(),
                    "contentType": content_type,
                }
            except BaseException:
                tmp_path.unlink(missing_ok=True)
                raise
        finally:
            conn.close()

    raise DouyinError("CDN 重定向次数过多，下载失败。")


def download_douyin_video(
    canonical_url,
    output_dir,
    *,
    video_id=None,
    extractor=None,
    media_fetcher=None,
    progress_cb=None,
    cancel_event=None,
):
    """Extract public CDN URLs and download MP4 + cover into output_dir."""
    out_dir = Path(output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    target_mp4 = out_dir / "video.mp4"
    target_cover = out_dir / "cover.jpg"

    if progress_cb:
        progress_cb({"status": "extracting", "stageText": "正在打开公开页提取视频直链…", "progress": 18})

    extract_fn = extractor or extract_public_page_metadata
    meta = extract_fn(canonical_url, video_id, cancel_event=cancel_event)

    if cancel_event and cancel_event.is_set():
        raise DownloadCancelled("下载已取消。")

    candidates = [u for u in (meta.get("candidateUrls") or []) if isinstance(u, str) and u.startswith("http")]
    if not candidates:
        raise DouyinError("公开页未返回可用的视频 CDN 地址。")

    if progress_cb:
        progress_cb({
            "status": "downloading",
            "stageText": "已获取视频直链，正在下载原片…",
            "progress": 25,
            "title": meta.get("title") or None,
            "author": meta.get("author") or None,
            "duration": meta.get("duration"),
            "width": meta.get("width"),
            "height": meta.get("height"),
            "codec": meta.get("codec"),
            "totalBytes": meta.get("expectedBytes"),
        })

    fetch_fn = media_fetcher or stream_download_media
    last_error = None
    download_meta = None

    for index, candidate_url in enumerate(candidates):
        if cancel_event and cancel_event.is_set():
            raise DownloadCancelled("下载已取消。")
        host = urlsplit(candidate_url).hostname or ""

        def on_chunk(downloaded, total, pct):
            if not progress_cb:
                return
            mapped = 25 + (pct * 0.70) if pct is not None else 45
            progress_cb({
                "status": "downloading",
                "stageText": f"正在从 {host} 下载原片…" if host else "正在下载原片…",
                "progress": round(min(95.0, mapped), 1),
                "downloadedBytes": downloaded,
                "totalBytes": total or meta.get("expectedBytes"),
                "cdnHost": host,
            })

        try:
            with usage.track("下载原片", cause="auto" if index else None):
                download_meta = fetch_fn(
                    candidate_url,
                    target_mp4,
                    expect_video=True,
                    max_bytes=MAX_DOWNLOAD_BYTES,
                    progress_cb=on_chunk,
                    cancel_event=cancel_event,
                )
            break
        except DownloadCancelled:
            raise
        except (DouyinError, OSError, http.client.HTTPException) as error:
            last_error = error
            if index + 1 < len(candidates) and progress_cb:
                progress_cb({"stageText": f"切换备用 CDN 节点重试（{index + 2}/{len(candidates)}）…"})

    if not download_meta or not target_mp4.is_file():
        raise DouyinError(f"所有 CDN 节点下载均失败：{last_error or '未知网络错误'}")

    if progress_cb:
        progress_cb({"stageText": "正在校验封装与生成封面…", "progress": 96})

    has_cover = False
    cover_url = meta.get("coverUrl")
    if cover_url and is_allowed_media_host(urlsplit(cover_url).hostname):
        try:
            fetch_fn(
                cover_url,
                target_cover,
                expect_video=False,
                max_bytes=MAX_COVER_BYTES,
                progress_cb=None,
                cancel_event=cancel_event,
            )
            has_cover = target_cover.is_file() and target_cover.stat().st_size > 0
        except (DouyinError, OSError, http.client.HTTPException):
            target_cover.unlink(missing_ok=True)
    if not has_cover:
        has_cover = extract_cover_frame(target_mp4, target_cover)

    probed = probe_video_file(target_mp4)
    title = (meta.get("title") or "").strip() or f"抖音视频 {video_id or meta.get('videoId') or ''}".strip()
    return {
        "title": title,
        "description": (meta.get("description") or "").strip(),
        "author": (meta.get("author") or "").strip(),
        "duration": probed["duration"] or meta.get("duration"),
        "width": probed["width"] or meta.get("width"),
        "height": probed["height"] or meta.get("height"),
        "fps": probed["fps"] or meta.get("fps"),
        "sizeBytes": probed["sizeBytes"] or download_meta.get("sizeBytes"),
        "codec": meta.get("codec") or "h264",
        "cdnHost": download_meta.get("finalHost") or urlsplit(candidates[0]).hostname or "",
        "uploadDate": str(meta.get("uploadDate") or ""),
        "hasVideo": True,
        "hasCover": has_cover,
        "filePath": str(target_mp4.resolve()),
    }


class DouyinLibrary:
    """Manages local Douyin video downloads (no login, no cookies, no yt-dlp)."""

    def __init__(self, root, *, downloader=None, url_resolver=None, model_provider=None, analyzer=None):
        self.root = Path(root)
        self.items_root = self.root / "items"
        self.items_root.mkdir(parents=True, exist_ok=True)
        self.ledger = usage.Ledger(self.root, "reference")
        self.downloader = downloader or download_douyin_video
        self.url_resolver = url_resolver
        self.model_provider = model_provider
        self.analyzer = analyzer or analyze_reference_video
        self.lock = RLock()
        self.executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="douyin-dl")
        self.analysis_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="douyin-analyze")
        self.cancel_events = {}
        self.futures = {}
        self.analysis_futures = {}
        self.refining_items = set()
        self.skill_library = None
        self.skill_errors = {}
        self._recover_interrupted()

    def bind_skills(self, library):
        """Backfill usable analyses locally, respecting explicitly deleted Skills."""
        with self.lock:
            self.skill_library = library
            for path in self.items_root.glob("*/analysis.json"):
                item_id = path.parent.name
                if not path.with_name("state.json").is_file() or library.reference_ids.get(item_id, "") is None:
                    continue
                self._sync_skill(item_id, self._read_analysis_raw(item_id))

    def _sync_skill(self, item_id, blueprint):
        if not self.skill_library or not blueprint or not compact_profile_summary(item_id, blueprint)["usable"]:
            return
        try:
            keys = blueprint["telemetry"]["keyframes"]
            frames = []
            for index in sorted({round(i * (len(keys) - 1) / 4) for i in range(5)}):
                try:
                    frames.append(self.keyframe_path(item_id, keys[index].get("filename")))
                except FileNotFoundError:
                    continue
            self.skill_library.sync_reference(item_id, blueprint, frames)
            self.skill_errors.pop(item_id, None)
        except Exception as error:
            # The paid analysis is already saved. Do not make a local write failure require a new analysis.
            self.skill_errors[item_id] = str(error) or "无法写入风格库"

    def _recover_interrupted(self):
        for folder in self.items_root.iterdir():
            state_path = folder / "state.json"
            if not folder.is_dir() or not state_path.is_file():
                continue
            try:
                item = json.loads(state_path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            self.ledger.safe(self.ledger.import_download, item)
            changed = False
            if item.get("status") in ("queued", "resolving", "extracting", "downloading"):
                item["status"] = "failed"
                item["stageText"] = "服务重启中断"
                item["error"] = "工作台上次退出时下载未完成，点击“重试”即可重新下载。"
                changed = True
            if item.get("analysisStatus") in ("queued", "running"):
                item["analysisStatus"] = "failed"
                item["analysisStageText"] = "服务重启中断"
                item["analysisError"] = "工作台上次退出时拆解未完成，可在参考片库重新拆解。"
                changed = True
            if changed:
                self._save_item(item)

    def shutdown(self):
        self.executor.shutdown(wait=True)
        self.analysis_executor.shutdown(wait=True)

    def config_public(self):
        chrome = find_chrome_executable()
        node = shutil.which("node")
        return {
            "engine": "chrome-public",
            "chromeAvailable": bool(chrome),
            "nodeAvailable": bool(node),
            "ready": bool(chrome and node),
        }

    def item_folder(self, item_id):
        if not re.fullmatch(r"[a-f0-9]{32}", item_id or ""):
            raise FileNotFoundError
        folder = self.items_root / item_id
        if not (folder / "state.json").is_file():
            raise FileNotFoundError
        return folder

    def _save_item(self, item):
        folder = self.items_root / item["id"]
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / "state.json"
        with tempfile.NamedTemporaryFile("w", dir=folder, suffix=".json", delete=False, encoding="utf-8") as tmp:
            json.dump(item, tmp, ensure_ascii=False, indent=2)
            pending = Path(tmp.name)
        pending.replace(path)
        for channel, key in (("download", "status"), ("analysis", "analysisStatus")):
            status = item.get(key)
            if not status or status == "none":
                continue
            if status not in ("queued", "failed", "cancelled", "completed"):
                status = "running"
            self.ledger.safe(self.ledger.transition, item["id"], channel, status, channel=channel,
                             cause=item.get(channel + "Cause", "first"), batch=item.get(channel + "Batch"))
        return item

    def _read_item(self, item_id):
        folder = self.item_folder(item_id)
        return json.loads((folder / "state.json").read_text(encoding="utf-8"))

    def _read_analysis_raw(self, item_id):
        path = self.items_root / item_id / "analysis.json"
        if not path.is_file():
            return None
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None

    def _save_analysis(self, item_id, blueprint):
        folder = self.items_root / item_id
        if not (folder / "state.json").is_file():
            return None
        path = folder / "analysis.json"
        with tempfile.NamedTemporaryFile("w", dir=folder, suffix=".json", delete=False, encoding="utf-8") as tmp:
            json.dump(blueprint, tmp, ensure_ascii=False, indent=2)
            pending = Path(tmp.name)
        try:
            revision = (blueprint.get("evidence") or {}).get("revision")
            if revision:
                if not re.fullmatch(r"[0-9a-f]{32}", revision):
                    raise DouyinError("无效的参考片证据版本。")
                revisions = folder / "revisions"
                revisions.mkdir(exist_ok=True)
                # Atomic creation, without overwriting the immutable revision.
                os.link(pending, revisions / f"{revision}.json")
            pending.replace(path)
        finally:
            pending.unlink(missing_ok=True)
        self._sync_skill(item_id, blueprint)
        return blueprint

    def _public_analysis(self, item_id, blueprint):
        if not blueprint:
            return None
        public = deepcopy(blueprint)
        stamp = public.get("analyzedAt") or now_ms()

        def public_frames(frames):
            available = []
            for frame in frames:
                fname = frame.get("filename")
                try:
                    self.keyframe_path(item_id, fname)
                except FileNotFoundError:
                    continue
                available.append({**frame, "url": f"/api/douyin/downloads/{item_id}/keyframes/{fname}?v={stamp}"})
            return available

        tel = public.setdefault("telemetry", {})
        tel["keyframes"] = public_frames(tel.get("keyframes") or [])
        for segment in (public.get("evidence") or {}).get("segments", []):
            segment["frames"] = public_frames(segment.get("frames") or [])
        return {**public, "id": item_id,
                "transcriptId": transcript_id(blueprint), "rewriteParts": rewrite_parts(blueprint)}

    def _public_item(self, item):
        folder = self.items_root / item["id"]
        video_file = folder / "video.mp4"
        cover_file = folder / "cover.jpg"
        has_video = video_file.is_file() and video_file.stat().st_size > 0
        has_cover = cover_file.is_file() and cover_file.stat().st_size > 0
        stamp = item.get("finishedAt") or item.get("createdAt") or now_ms()
        analysis = self._read_analysis_raw(item["id"])
        has_analysis = bool(analysis)
        analysis_status = item.get("analysisStatus") or ("completed" if has_analysis else "none")
        return {
            **item,
            "usage": self.ledger.safe(self.ledger.brief, item["id"]),
            "createdAtIso": iso_time(item["createdAt"]) if item.get("createdAt") else None,
            "hasVideo": has_video,
            "hasCover": has_cover,
            "videoUrl": f"/api/douyin/downloads/{item['id']}/video.mp4" if has_video else None,
            "coverUrl": f"/api/douyin/downloads/{item['id']}/cover.jpg?v={stamp}" if has_cover else None,
            "filePath": str(video_file.resolve()) if has_video else None,
            "downloadFilename": safe_filename(item.get("title"), item.get("videoId")),
            "analysisStatus": analysis_status,
            "analysisProgress": item.get("analysisProgress", 100 if has_analysis else 0),
            "analysisStageText": item.get("analysisStageText") or ("已生成参考片风格" if has_analysis else ""),
            "analysisError": item.get("analysisError"),
            "hasAnalysis": has_analysis,
            "skillId": self.skill_library.reference_ids.get(item["id"]) if self.skill_library else None,
            "skillError": self.skill_errors.get(item["id"]),
            "styleSummary": compact_profile_summary(item["id"], analysis) if analysis else None,
        }

    def resolve_preview(self, raw_text):
        return resolve_douyin_url(raw_text, resolver=self.url_resolver)

    def list_downloads(self):
        with self.lock:
            items = []
            for folder in self.items_root.iterdir():
                state_path = folder / "state.json"
                if not folder.is_dir() or not state_path.is_file():
                    continue
                try:
                    data = json.loads(state_path.read_text(encoding="utf-8"))
                    items.append(self._public_item(data))
                except (OSError, json.JSONDecodeError):
                    continue
            items.sort(key=lambda entry: entry.get("createdAt") or 0, reverse=True)
            return {"items": items}

    def get_download(self, item_id):
        with self.lock:
            return self._public_item(self._read_item(item_id))

    def start_download(self, raw_text):
        raw_url = extract_douyin_url(raw_text)
        video_id = extract_video_id_from_url(raw_url)
        with self.lock:
            item_id = uuid4().hex
            stamp = now_ms()
            item = {
                "id": item_id,
                "rawInput": raw_text.strip(),
                "sourceUrl": raw_url,
                "canonicalUrl": f"https://www.douyin.com/video/{video_id}" if video_id else None,
                "videoId": video_id,
                "title": f"抖音视频 {video_id}" if video_id else "正在解析抖音链接…",
                "description": "",
                "author": "",
                "status": "queued",
                "stageText": "等待开始…",
                "progress": 0,
                "downloadedBytes": 0,
                "totalBytes": None,
                "duration": None,
                "width": None,
                "height": None,
                "fps": None,
                "sizeBytes": None,
                "codec": None,
                "cdnHost": "",
                "uploadDate": "",
                "blocked": False,
                "error": None,
                "createdAt": stamp,
                "finishedAt": None,
            }
            self._save_item(item)
            self._submit(item_id)
            return self._public_item(item)

    def retry_download(self, item_id):
        with self.lock:
            item = self._read_item(item_id)
            if item["status"] in ("queued", "resolving", "extracting", "downloading"):
                raise DouyinError("该视频正在下载中。")
            item.update(
                status="queued",
                stageText="等待重新下载…", downloadCause="manual" if item.get("status") == "failed" else "redo",
                progress=0,
                downloadedBytes=0,
                totalBytes=None,
                blocked=False,
                error=None,
                finishedAt=None,
            )
            self._save_item(item)
            self._submit(item_id)
            return self._public_item(item)

    def cancel_download(self, item_id):
        with self.lock:
            item = self._read_item(item_id)
            event = self.cancel_events.get(item_id)
            if event:
                event.set()
            if item["status"] in ("queued", "resolving", "extracting", "downloading"):
                item.update(status="cancelled", stageText="已取消", error="已取消下载。", finishedAt=now_ms())
                self._save_item(item)
            return self._public_item(item)

    def delete_download(self, item_id):
        with self.lock:
            if item_id in self.refining_items:
                raise DouyinError("参考片正在微调或改写，请稍候。")
            folder = self.item_folder(item_id)
            item = self._read_item(item_id)
            if item["status"] in ("queued", "resolving", "extracting", "downloading"):
                event = self.cancel_events.get(item_id)
                if event:
                    event.set()
            analysis_future = self.analysis_futures.pop(item_id, None)
            if analysis_future:
                analysis_future.cancel()
            shutil.rmtree(folder, ignore_errors=True)
            self.ledger.safe(self.ledger.purge, item_id)
            self.cancel_events.pop(item_id, None)
            self.futures.pop(item_id, None)
            return {"deleted": item_id}

    def media_path(self, item_id, filename):
        if filename not in ("video.mp4", "cover.jpg"):
            raise FileNotFoundError
        target = self.item_folder(item_id) / filename
        if not target.is_file():
            raise FileNotFoundError
        return target

    def keyframe_path(self, item_id, filename):
        if not isinstance(filename, str) or not FRAME_NAME.fullmatch(filename):
            raise FileNotFoundError
        target = self.item_folder(item_id) / "keyframes" / filename
        if target.parent.is_symlink() or target.is_symlink() or not target.is_file():
            raise FileNotFoundError
        return target

    def get_analysis(self, item_id):
        with self.lock:
            item = self._read_item(item_id)
            blueprint = self._read_analysis_raw(item_id)
            return {
                "item": self._public_item(item),
                "analysis": self._public_analysis(item_id, blueprint),
            }

    def update_analysis(self, item_id, patch):
        with self.lock:
            item = self._read_item(item_id)
            if item.get("analysisStatus") in ("queued", "running") or item_id in self.refining_items:
                raise DouyinError("当前参考片正在拆解或微调中，请稍候再保存。")
            existing = self._read_analysis_raw(item_id)
            if not existing:
                raise DouyinError("请先完成参考片拆解后再进行编辑。")
            updated = merge_blueprint_edits(existing, patch, item)
            self._save_analysis(item_id, updated)
            item.update(
                analysisStatus="completed",
                analysisProgress=100,
                analysisStageText="已保存手动调整",
                analysisError=None,
            )
            self._save_item(item)
            return {
                "item": self._public_item(item),
                "analysis": self._public_analysis(item_id, updated),
            }

    def rewrite_narration(self, item_id, data):
        with self.lock:
            item = self._read_item(item_id)
            if item.get("analysisStatus") in ("queued", "running") or item_id in self.refining_items:
                raise DouyinError("参考片正在拆解、微调或改写，请稍候。")
            blueprint = self._read_analysis_raw(item_id)
            self.refining_items.add(item_id)
        outcome = "failed"
        try:
            self.ledger.safe(self.ledger.transition, item_id, "rewrite", "running", channel="rewrite")
            with usage.operation(self.ledger, item_id, "rewrite", "rewrite"):
                result = rewrite_narration(blueprint, data, self.model_provider)
            outcome = "completed"
            return result
        finally:
            with self.lock:
                self.ledger.safe(self.ledger.transition, item_id, "rewrite", outcome, channel="rewrite")
                self.refining_items.discard(item_id)

    def refine_analysis(self, item_id, section, instruction, model_id=None):
        with self.lock:
            folder = self.item_folder(item_id)
            item = self._read_item(item_id)
            if item.get("analysisStatus") in ("queued", "running") or item_id in self.refining_items:
                raise DouyinError("当前参考片正在拆解或微调中，请稍候。")
            existing = self._read_analysis_raw(item_id)
            if not existing:
                raise DouyinError("请先完成参考片拆解后再进行微调。")
            self.refining_items.add(item_id)

        try:
            self.ledger.safe(
                self.ledger.transition,
                item_id,
                "analysis",
                "running",
                channel="analysis",
                cause="redo",
                batch=uuid4().hex,
            )
            with usage.operation(self.ledger, item_id, "analysis", "analysis"):
                refined = refine_blueprint_section(
                    existing,
                    section,
                    instruction,
                    folder / "keyframes",
                    item,
                    self.model_provider,
                    model_id=model_id,
                )
            with self.lock:
                latest_item = self._read_item(item_id)
                latest_bp = self._read_analysis_raw(item_id) or existing
                if section == "overview":
                    section_patch = {
                        "identity": refined["identity"],
                        "visualSystem": refined["visualSystem"],
                        "contracts": {"cinemaPromptBlock": refined["contracts"]["cinemaPromptBlock"]},
                    }
                elif section == "editing":
                    section_patch = {
                        "editingGrammar": refined["editingGrammar"],
                        "contracts": {"storyboardPromptBlock": refined["contracts"]["storyboardPromptBlock"]},
                    }
                elif section == "narration":
                    section_patch = {
                        "narrationSystem": refined["narrationSystem"],
                        "contracts": {"scriptPromptBlock": refined["contracts"]["scriptPromptBlock"]},
                    }
                else:
                    section_patch = {"contracts": refined["contracts"]}
                merged = merge_blueprint_edits(latest_bp, section_patch, latest_item)
                merged["lastRefinementModel"] = refined.get("lastRefinementModel")
                self._save_analysis(item_id, merged)
                latest_item.update(
                    analysisStatus="completed",
                    analysisProgress=100,
                    analysisStageText="已完成模块微调",
                    analysisError=None,
                )
                self._save_item(latest_item)
                return {
                    "item": self._public_item(latest_item),
                    "analysis": self._public_analysis(item_id, merged),
                }
        except Exception:
            self.ledger.safe(
                self.ledger.transition,
                item_id,
                "analysis",
                "completed",
                channel="analysis",
            )
            raise
        finally:
            with self.lock:
                self.refining_items.discard(item_id)

    def list_profiles(self):
        with self.lock:
            profiles = []
            for folder in self.items_root.iterdir():
                state_path = folder / "state.json"
                analysis_path = folder / "analysis.json"
                if not folder.is_dir() or not state_path.is_file() or not analysis_path.is_file():
                    continue
                try:
                    item = json.loads(state_path.read_text(encoding="utf-8"))
                    blueprint = json.loads(analysis_path.read_text(encoding="utf-8"))
                except (OSError, json.JSONDecodeError):
                    continue
                summary = compact_profile_summary(item["id"], blueprint)
                summary["videoUrl"] = f"/api/douyin/downloads/{item['id']}/video.mp4" if (folder / "video.mp4").is_file() else None
                profiles.append(summary)
            profiles.sort(key=lambda entry: entry.get("analyzedAt") or 0, reverse=True)
            return {"profiles": profiles}

    def get_reference_snapshot(self, item_id):
        with self.lock:
            self.item_folder(item_id)
            blueprint = self._read_analysis_raw(item_id)
            if not blueprint:
                raise DouyinError("该参考视频尚未完成深度拆解，请先在参考片库中点击「拆解并生成 Skill」。")
            return {
                **blueprint,
                "referenceId": item_id,
                "summary": compact_profile_summary(item_id, blueprint),
            }

    def rebuild_evidence(self, item_id):
        return {"ok": True, "item": self.start_analysis(item_id, offline=True)}

    def start_analysis(self, item_id, model_id=None, *, offline=False):
        with self.lock:
            if item_id in self.refining_items:
                raise DouyinError("参考片正在微调或改写，请稍候。")
            folder = self.item_folder(item_id)
            item = self._read_item(item_id)
            if item.get("status") != "completed" or not (folder / "video.mp4").is_file():
                raise DouyinError("请等视频下载完成后再进行深度拆解。")
            if offline and not self._read_analysis_raw(item_id):
                raise DouyinError("请先完成参考片拆解。")
            if item.get("analysisStatus") in ("queued", "running"):
                if offline:
                    raise DouyinError("当前参考片正在拆解，请稍候。")
                return self._public_item(item)
            item.update(
                analysisStatus="queued",
                analysisBatch=uuid4().hex,
                analysisCause=("manual" if item.get("analysisStatus") == "failed" else
                               "redo" if self._read_analysis_raw(item_id) else "first"),
                analysisProgress=5,
                analysisStageText="正在排队补充本机证据…" if offline else "正在排队拆解视频…",
                analysisError=None,
            )
            self._save_item(item)
            self.analysis_futures[item_id] = self.analysis_executor.submit(self._run_analysis, item_id, model_id, offline)
            return self._public_item(item)

    def _run_analysis(self, item_id, model_id=None, offline=False):
        try:
            with self.lock:
                folder = self.item_folder(item_id)
                item = self._read_item(item_id)
            self._update(item_id, analysisStatus="running", analysisProgress=10, analysisStageText="正在读取视频信号与切镜数据…", analysisError=None)

            def on_progress(pct, text):
                self._update(item_id, analysisStatus="running", analysisProgress=pct, analysisStageText=text)

            # Keep evidence private to the run until all remote steps and manual locks validate.
            with tempfile.TemporaryDirectory(prefix="observations-", dir=folder) as tmp:
                staging = Path(tmp)
                with usage.operation(self.ledger, item_id, "analysis", "analysis"):
                    previous = self._read_analysis_raw(item_id)
                    if offline:
                        blueprint = rebuild_reference_evidence(
                            previous, folder / "video.mp4", staging, progress_cb=on_progress,
                            local_root=self.root.parent,
                        )
                    else:
                        blueprint = self.analyzer(
                            folder / "video.mp4", staging, item, self.model_provider,
                            model_id=model_id, progress_cb=on_progress,
                        )
                        if (previous and compact_profile_summary(item_id, previous)["usable"]
                                and blueprint.get("analysisMode") == "telemetry-text"):
                            raise DouyinError("本次模型没有完成图片分析，已保留上次可用版本。请核对视觉模型配置。")
                        carry_annotations(previous, blueprint)
                with self.lock:
                    self.item_folder(item_id)
                    keyframes = folder / "keyframes"
                    if keyframes.is_symlink():
                        raise DouyinError("参考片证据目录无效。")
                    keyframes.mkdir(exist_ok=True)
                    for frame in staging.iterdir():
                        if frame.is_file() and not frame.is_symlink() and FRAME_NAME.fullmatch(frame.name):
                            os.link(frame, keyframes / frame.name)
                    self._save_analysis(item_id, blueprint)
                self._update(
                    item_id,
                    analysisStatus="completed",
                    analysisProgress=100,
                    analysisStageText="已补充本机证据" if offline else "已生成参考片风格",
                    analysisError=None,
                )
        except Exception as error:
            self._update(
                item_id,
                analysisStatus="failed",
                analysisProgress=0,
                analysisStageText="拆解失败",
                analysisError=str(error) or "参考视频拆解失败，请稍后重试。",
            )
        finally:
            with self.lock:
                self.analysis_futures.pop(item_id, None)
                if not (self.items_root / item_id / "state.json").is_file():
                    shutil.rmtree(self.items_root / item_id, ignore_errors=True)
                    self.ledger.safe(self.ledger.purge, item_id)

    def _submit(self, item_id):
        cancel_event = Event()
        self.cancel_events[item_id] = cancel_event
        self.futures[item_id] = self.executor.submit(self._run_download, item_id, cancel_event)

    def _update(self, item_id, **fields):
        with self.lock:
            try:
                item = self._read_item(item_id)
            except FileNotFoundError:
                return None
            if item["status"] == "cancelled" and fields.get("status") != "cancelled":
                return item
            item.update(fields)
            return self._save_item(item)

    def _run_download(self, item_id, cancel_event):
        try:
            with self.ledger.bind(item_id, "download"):
                return self._download(item_id, cancel_event)
        finally:
            with self.lock:
                if not (self.items_root / item_id / "state.json").is_file():
                    shutil.rmtree(self.items_root / item_id, ignore_errors=True)
                    self.ledger.safe(self.ledger.purge, item_id)

    def _download(self, item_id, cancel_event):
        try:
            with self.lock:
                item = self._read_item(item_id)
                folder = self.items_root / item_id
            if cancel_event.is_set():
                raise DownloadCancelled("下载已取消。")

            self._update(item_id, status="resolving", stageText="正在解析抖音短链…", progress=6)
            resolved = resolve_douyin_url(item["rawInput"], resolver=self.url_resolver)
            if cancel_event.is_set():
                raise DownloadCancelled("下载已取消。")

            self._update(
                item_id,
                status="extracting",
                videoId=resolved["videoId"],
                canonicalUrl=resolved["canonicalUrl"],
                title=item["title"] if item.get("videoId") else f"抖音视频 {resolved['videoId']}",
                stageText="已解析视频 ID，正在打开公开页提取直链…",
                progress=14,
            )

            def on_progress(patch):
                if cancel_event.is_set():
                    return
                update_fields = {k: v for k, v in patch.items() if v is not None}
                if update_fields:
                    self._update(item_id, **update_fields)

            with usage.operation(self.ledger, item_id, "download", "download"):
                result = self.downloader(
                    resolved["canonicalUrl"],
                    folder,
                    video_id=resolved["videoId"],
                    progress_cb=on_progress,
                    cancel_event=cancel_event,
                )
            if cancel_event.is_set():
                raise DownloadCancelled("下载已取消。")

            self._update(
                item_id,
                status="completed",
                stageText="下载完成",
                progress=100,
                title=result["title"],
                description=result["description"],
                author=result["author"],
                duration=result["duration"],
                width=result["width"],
                height=result["height"],
                fps=result["fps"],
                sizeBytes=result["sizeBytes"],
                downloadedBytes=result["sizeBytes"] or 0,
                totalBytes=result["sizeBytes"],
                codec=result.get("codec"),
                cdnHost=result.get("cdnHost") or "",
                uploadDate=result["uploadDate"],
                blocked=False,
                error=None,
                finishedAt=now_ms(),
            )
        except DownloadCancelled:
            self._update(item_id, status="cancelled", stageText="已取消", error="已取消下载。", finishedAt=now_ms())
        except DouyinError as error:
            self._update(
                item_id,
                status="failed",
                stageText="触发页面验证" if error.blocked else "下载失败",
                blocked=error.blocked,
                error=str(error),
                finishedAt=now_ms(),
            )
        except Exception as error:
            self._update(
                item_id,
                status="failed",
                stageText="下载失败",
                blocked=False,
                error=f"下载过程中出现异常：{error}",
                finishedAt=now_ms(),
            )
        finally:
            with self.lock:
                self.cancel_events.pop(item_id, None)


def main(argv=None):
    parser = argparse.ArgumentParser(description="免登录下载公开抖音视频（公开页直链提取 + HTTP 直下）")
    parser.add_argument("input", help="抖音分享文案、v.douyin.com 短链或 douyin.com 视频链接")
    parser.add_argument("--out", "-o", type=Path, default=Path.cwd(), help="保存目录（默认当前目录）")
    parser.add_argument("--resolve-only", action="store_true", help="仅解析短链并输出标准视频链接，不下载")
    args = parser.parse_args(argv)

    try:
        resolved = resolve_douyin_url(args.input)
        if args.resolve_only:
            print(f"解析成功: video_id={resolved['videoId']} -> {resolved['canonicalUrl']}")
            return 0
        print(f"已解析链接: {resolved['canonicalUrl']} (ID: {resolved['videoId']})", flush=True)
        with tempfile.TemporaryDirectory(prefix="vf-douyin-cli-") as tmp:
            result = download_douyin_video(
                resolved["canonicalUrl"],
                Path(tmp),
                video_id=resolved["videoId"],
                progress_cb=lambda p: print(f"[{p.get('progress', 0):>5}%] {p.get('stageText', '')}", flush=True)
                if p.get("stageText")
                else None,
            )
            args.out.mkdir(parents=True, exist_ok=True)
            dest = args.out / safe_filename(result["title"], resolved["videoId"])
            shutil.copy2(Path(result["filePath"]), dest)
            print(
                f"下载完成: {dest} "
                f"({result.get('width') or '?'}x{result.get('height') or '?'}, "
                f"{result.get('duration') or '?'}s, "
                f"{round((result.get('sizeBytes') or 0) / (1024 * 1024), 2)} MB, "
                f"CDN: {result.get('cdnHost') or '?'})"
            )
            return 0
    except DouyinError as error:
        print(f"错误: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
