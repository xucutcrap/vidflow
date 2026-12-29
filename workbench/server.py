"""Run the workbench on loopback and an optional private LAN address with a small same-origin HTTP API."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import fcntl
from ipaddress import IPv4Address
from threading import Thread
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import re
import subprocess
import traceback
from urllib.parse import parse_qs, quote, unquote, urlsplit

from .cover_design import CoverServiceError, MAX_REQUEST_BYTES, image_connection, image_service_info
from .contracts import can_resume
from .douyin import DouyinLibrary
from .frontend import WEB, build_web, frontend_version, static_file, watch_web
from .jobs import Conflict, Jobs, UPLOADED_VOICE
from .model_provider import ModelProvider, VOICE_CATALOG
from .production import Production, ROOT
from .projects import Projects
from . import creative_provider, film_fframes, film_rust, recording
from .publication import COVER_FORMATS, COVER_NAME, cover_revision, current_cover, format_cover, publication_package
from .recording import UploadTooLarge
from .scenarios import ACTIVE_SCENARIOS, DEFAULT_SCENARIO
from .styles import STYLES
from .skill_films import Films, usage_rows
from .skill_library import receive
from .skill_agent import probe as probe_skill_model
from .tutorials import Tutorials

FILES = {"sample.mp4", "final.mp4", "subtitles.srt", COVER_NAME, "narration.wav", "voice-preview.wav"}
COVER_FILES = {f"cover-{style}.jpg": style for style in COVER_FORMATS}


def bind_handler(jobs, static, model_provider, douyin=None, preview_pool=None):
    douyin = douyin or DouyinLibrary(jobs.root.parent / "douyin", model_provider=model_provider)
    projects = Projects(jobs)
    films = Films(jobs.root.parent, model_provider, jobs.production, preview_pool)
    douyin.bind_skills(films.lib)
    tutorials = Tutorials(jobs.root.parent / "tutorials")

    def selected_reference(data, item):
        if not item:
            return None
        profile = douyin.get_reference_snapshot(item)
        revision = (profile.get("evidence") or {}).get("revision", "")
        if "referenceRevision" in data and (data["referenceRevision"] or "") != revision:
            raise Conflict("参考片已更新，请核对并重新选择要使用的版本。")
        return profile

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, _format, *_args):
            pass

        def json(self, status, payload):
            body = json.dumps(payload, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def send_file(self, path, download=False, download_name=None):
            with path.open("rb") as file:
                size = path.stat().st_size
                start, end = 0, size - 1
                state = 200
                header = self.headers.get("Range")
                if header:
                    match = re.fullmatch(r"bytes=(\d*)-(\d*)", header)
                    if match and any(match.groups()):
                        low, high = match.groups()
                        start = int(low) if low else max(0, size - int(high))
                        end = min(end, int(high)) if low and high else end
                        state = 206
                    if state != 206 or start > end:
                        self.send_response(416)
                        self.send_header("Content-Range", f"bytes */{size}")
                        self.end_headers()
                        return
                self.send_response(state)
                self.send_header("Content-Type", "text/plain; charset=utf-8" if path.suffix == ".srt"
                                 else mimetypes.guess_type(path.name)[0] or "application/octet-stream")
                self.send_header("Accept-Ranges", "bytes")
                self.send_header("Content-Length", str(end - start + 1))
                self.send_header("Cache-Control", "no-store")
                if state == 206:
                    self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
                if download:
                    name = download_name or path.name
                    ascii_name = re.sub(r"[^A-Za-z0-9._-]+", "_", name).strip("_") or path.name
                    self.send_header(
                        "Content-Disposition",
                        f'attachment; filename="{ascii_name}"; filename*=UTF-8\'\'{quote(name)}',
                    )
                self.end_headers()
                file.seek(start)
                remaining = end - start + 1
                while remaining:
                    chunk = file.read(min(remaining, 256 * 1024))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)

        def dispatch(self, method):
            host = self.headers.get("Host")
            address, port = self.server.server_address[:2]
            allowed = {f"{address}:{port}"}
            if address == "127.0.0.1":
                allowed.add(f"localhost:{port}")
            if host not in allowed:
                return self.json(403, {"error": "请从本机工作台访问。"})
            url = urlsplit(self.path)
            parts = url.path.strip("/").split("/")
            if method == "GET":
                if parts == ["api","skills"]:
                    return self.json(200, {"skills": films.lib.list(), "projects": films.list(),
                                           "fframesAvailable": film_fframes.available(), "rustAvailable": film_rust.available()})
                if len(parts)==5 and parts[:2]==["api","skills"] and parts[4]=="export":
                    return self.send_file(films.lib.export(parts[2],int(parts[3])), True, parts[2]+".zip")
                if parts == ["api","films"]:
                    return self.json(200, {"projects":films.list()})
                if len(parts) == 4 and parts[:2] == ["api", "films"] and parts[3] == "narration.wav":
                    return self.send_file(films.speech_track(parts[2]))
                if (len(parts) == 5 and parts[:2] == ["api", "films"] and parts[3] == "speech"
                        and re.fullmatch(r"[0-9]{1,6}\.wav", parts[4])):
                    return self.send_file(films.speech_clip(parts[2], int(parts[4][:-4])))
                if len(parts) == 4 and parts[:2] == ["api", "films"] and parts[3] == "review.wav":
                    options = parse_qs(url.query)
                    version = options.get("version", [None])[0]
                    if version not in (None, "original", "enhanced"):
                        raise ValueError("请选择原声或增强版")
                    enhanced = None if version is None else version == "enhanced"
                    return self.send_file(films.review_audio(parts[2], enhanced, sample=options.get("sample") == ["1"]))
                if (len(parts) == 4 and parts[:2] == ["api", "films"]
                        and (parts[3] == COVER_NAME or parts[3] in COVER_FILES)):
                    path = films.cover(parts[2], COVER_FILES.get(parts[3]))
                    return self.send_file(path, url.query == "download=1", download_name=parts[3])
                if len(parts)==3 and parts[:2]==["api","films"]:
                    return self.json(200, films.detail(parts[2]))
                if len(parts) == 5 and parts[:2] == ["api", "films"] and parts[3] == "rust":
                    return self.send_file(films.rust_source(parts[2], parts[4]), True, "scene-" + parts[4] + ".rs")
                if len(parts)==5 and parts[:2]==["api","films"] and parts[3] in ("clips","exports"):
                    if not re.fullmatch(r"[a-zA-Z0-9_-]+\.(mp4|jpg|png|srt|json)",parts[4]):
                        raise FileNotFoundError
                    return self.send_file(films.folder(parts[2])/parts[3]/parts[4], url.query=="download=1")
                if url.path == "/api/frontend-version":
                    return self.json(200, frontend_version(static))
                asset = static_file(static, url.path)
                if asset:
                    return self.send_file(asset)
                if len(parts) == 4 and parts[:2] == ["api", "tutorials"]:
                    return self.send_file(tutorials.file(parts[2], unquote(parts[3])), url.query == "download=1")
                if parts == ["api", "usage", "rates"]:
                    models = {"cosyvoice-v3-flash", "cosyvoice-v3-plus", "qwen3-asr-flash"}
                    for module in ("script", "storyboard", "transcription", "reference"):
                        provider = model_provider.module(module)
                        selected = provider.public()["defaultModel"]
                        if selected:
                            models.add(selected)
                    cover = image_service_info(model_provider).get("model")
                    if cover:
                        models.add(cover)
                    return self.json(200, {"rates": jobs.ledger.rates(), "models": sorted(models)})
                if parts == ["api", "usage"]:
                    query = {k: values[0] for k, values in parse_qs(url.query).items()}
                    owner = query.get("owner")
                    category = query.get("category", "job")
                    start, end = int(query.get("from", 0)), int(query.get("to", 2**63 - 1))
                    if category not in ("job", "reference") or not 0 <= start < end <= 2**63 - 1:
                        raise ValueError("请选择有效的统计范围。")
                    filters = {k: query[k] for k in ("model", "provider", "stage", "phase", "reason", "shot", "batch", "kind") if query.get(k)}
                    film_projects = list(films.projects(owner)) if not owner or category == "job" else []
                    result = jobs.ledger.report(owner, category, start, end,
                        max(0, int(query.get("offset", 0))), 50, filters,
                        extra_rows=(row for p in film_projects for row in usage_rows(p)))
                    if not owner or category == "reference":
                        items = jobs.store.list(summary=True)["jobs"] + projects.store.list(summary=True)["jobs"]
                        items.extend(dict(id=p["id"], sourceTitle=p["name"], status=p["status"], stage="composition")
                                     for p in film_projects)
                        result["names"] = {j["id"]: (j.get("draft") or {}).get("title") or j.get("sourceTitle") for j in items}
                        if owner:
                            result["linked"] = [j["id"] for j in items if (j.get("referenceProfile") or {}).get("id") == owner]
                        else:
                            meta = {j["id"]: {"status": j.get("status"), "stage": j.get("stage")} for j in items}
                            for item in douyin.list_downloads()["items"]:
                                result["names"][item["id"]] = item.get("title") or "参考片"
                                meta[item["id"]] = {"status": item.get("analysisStatus") or item.get("status")}
                            result["objectMeta"] = meta
                    return self.json(200, result)
                if parts == ["api", "projects"]:
                    return self.json(200, projects.store.list(summary=True))
                if len(parts) == 3 and parts[:2] == ["api", "projects"]:
                    return self.json(200, projects.public(parts[2]))
                if len(parts) == 5 and parts[:2] == ["api", "projects"] and parts[3] == "files":
                    return self.send_file(projects.file(parts[2], parts[4]), url.query == "download=1")
                if parts == ["api", "jobs"]:
                    summary = parse_qs(url.query).get("view") == ["summary"]
                    result = jobs.list(summary=summary)
                    if summary:
                        result["jobs"].extend(projects.store.list(summary=True)["jobs"])
                        result["jobs"].extend(films.summaries())
                        result["jobs"].sort(key=lambda j: j.get("createdAt", 0), reverse=True)
                    return self.json(200, result)
                if parts == ["api", "scenarios"]:
                    return self.json(200, {"default": DEFAULT_SCENARIO.id,
                                           "scenarios": [item.public() for item in ACTIVE_SCENARIOS.values()]})
                if parts == ["api", "model-settings"]:
                    return self.json(200, {**model_provider.settings(), "voice": model_provider.voice_public(),
                                           "cover": image_service_info(model_provider)})
                if parts == ["api", "model-provider"]:
                    return self.json(200, model_provider.public())
                if len(parts) == 3 and parts[:2] == ["api", "model-modules"]:
                    config = model_provider.module(parts[2]).public()
                    if parts[2] == "storyboard":
                        config["shotConcurrency"] = model_provider.storyboard_concurrency()
                        config["generators"] = creative_provider.available()
                        config["recordingLimits"] = dict(bytes=recording.MAX_BYTES, seconds=recording.MAX_SECONDS,
                                                         audioFormats=recording.VOICE_FORMATS)
                    return self.json(200, config)
                if parts == ["api", "voice-provider"]:
                    return self.json(200, model_provider.voice_public())
                if parts == ["api", "cover-provider"]:
                    return self.json(200, image_service_info(model_provider))
                if parts == ["api", "voice-catalog"]:
                    return self.json(200, VOICE_CATALOG)
                if parts == ["api", "douyin", "config"]:
                    return self.json(200, douyin.config_public())
                if parts == ["api", "douyin", "profiles"]:
                    return self.json(200, douyin.list_profiles())
                if parts == ["api", "douyin", "downloads"]:
                    return self.json(200, douyin.list_downloads())
                if len(parts) == 4 and parts[:3] == ["api", "douyin", "downloads"]:
                    return self.json(200, douyin.get_download(parts[3]))
                if len(parts) == 5 and parts[:3] == ["api", "douyin", "downloads"] and parts[4] == "analysis":
                    return self.json(200, douyin.get_analysis(parts[3]))
                if len(parts) == 5 and parts[:3] == ["api", "douyin", "downloads"] and parts[4] in ("video.mp4", "cover.jpg"):
                    item = douyin.get_download(parts[3])
                    target = douyin.media_path(parts[3], parts[4])
                    download_name = item.get("downloadFilename") if parts[4] == "video.mp4" else None
                    return self.send_file(target, url.query == "download=1", download_name=download_name)
                if len(parts) == 6 and parts[:3] == ["api", "douyin", "downloads"] and parts[4] == "keyframes":
                    return self.send_file(douyin.keyframe_path(parts[3], parts[5]))
                if len(parts) == 2 and parts[0] == "style-previews":
                    style_id, extension = os.path.splitext(parts[1])
                    if style_id in STYLES and extension == ".webp":
                        return self.send_file(WEB / "style-previews" / parts[1])
                if len(parts) == 4 and parts[:2] == ["api", "jobs"] and parts[3] == "source":
                    job = jobs.read(parts[2])
                    source = jobs._read_optional(parts[2], "source-text.json") if job.get("sourceType") == "text" else None
                    article = jobs._read_optional(parts[2], "article.json")
                    return self.json(200, {"sourceType": job.get("sourceType", "url"), "url": job.get("url", ""), "text": source.get("text", "") if source else "", "article": article})
                if len(parts) == 3 and parts[:2] == ["api", "jobs"]:
                    if (projects.store.folder(parts[2]) / "state.json").is_file():
                        return self.json(200, projects.public(parts[2]))
                    return self.json(200, jobs.public(parts[2]))
                if len(parts) == 4 and parts[:2] == ["api", "jobs"] and parts[3] == "drafts":
                    return self.json(200, {"drafts": jobs.drafts(parts[2])})
                if len(parts) == 4 and parts[:2] == ["api", "jobs"] and parts[3] == "log":
                    log = jobs.folder(parts[2]) / "log.txt"
                    return self.json(200, {"text": log.read_text(encoding="utf-8") if log.exists() else ""})
                if len(parts) == 5 and parts[:2] == ["api", "jobs"] and parts[3] == "scene" and parts[4].endswith(".png"):
                    index = int(parts[4][:-4])
                    return self.send_file(jobs.thumbnail(parts[2], index))
                if len(parts) == 5 and parts[:2] == ["api", "jobs"] and parts[3] == "evidence":
                    return self.send_file(jobs.evidence_file(parts[2], parts[4]))
                if len(parts) == 4 and parts[:2] == ["api", "jobs"] and parts[3] == "recording":
                    return self.json(200, jobs.recording_info(parts[2]))
                if len(parts) == 6 and parts[:2] == ["api", "jobs"] and parts[3] == "recording":
                    return self.send_file(jobs.recording_file(parts[2], parts[4], parts[5]))
                if len(parts) == 4 and parts[:2] == ["api", "jobs"] and parts[3] == "transcript":
                    with jobs.lock:
                        return self.json(200, jobs.transcript(parts[2]))
                if len(parts) == 5 and parts[:2] == ["api", "jobs"] and parts[3] == "shots":
                    return self.json(200, jobs.shot_preview(parts[2], int(parts[4])))
                if len(parts) == 4 and parts[:2] == ["api", "jobs"] and parts[3] == "publication":
                    job = jobs.read(parts[2])
                    if job["status"] != "completed":
                        raise Conflict("成片完成后可查看发布资料。")
                    try:
                        package = publication_package(jobs.folder(job["id"]), job)
                    except (OSError, subprocess.SubprocessError, KeyError, StopIteration):
                        return self.json(500, {"error": "暂时无法读取成片信息。"})
                    return self.json(200, {**package, "imageService": image_service_info(model_provider)})
                if len(parts) == 4 and parts[:2] == ["api", "jobs"] and parts[3] in ("narration-original.wav", "narration-enhanced.wav"):
                    job = jobs.read(parts[2])
                    if job.get("productionMode") != UPLOADED_VOICE or not job.get("voiceFull"):
                        raise FileNotFoundError
                    path = jobs.folder(parts[2]) / parts[3]
                    if parts[3] == "narration-enhanced.wav" and not path.is_file():
                        path = jobs.folder(parts[2]) / "narration.wav"
                    return self.send_file(path)
                if len(parts) == 4 and parts[:2] == ["api", "jobs"] and (parts[3] in FILES or parts[3] in COVER_FILES):
                    job = jobs.read(parts[2])
                    if parts[3] not in ("sample.mp4", "narration.wav", "voice-preview.wav") and job["status"] != "completed":
                        raise FileNotFoundError
                    folder = jobs.folder(job["id"])
                    if parts[3] == COVER_NAME:
                        return self.send_file(current_cover(folder), url.query == "download=1", download_name=COVER_NAME)
                    if parts[3] in COVER_FILES:
                        cover = format_cover(folder, COVER_FILES[parts[3]])
                        if cover_revision(folder, cover) is None:
                            raise FileNotFoundError
                        return self.send_file(cover, url.query == "download=1")
                    return self.send_file(folder / parts[3], url.query == "download=1")
            if method == "POST":
                if (parts==["api","skills","upload"] and self.headers.get("Origin") in (None,f"http://{host}")
                        and self.headers.get_content_type()=="application/octet-stream"):
                    self.connection.settimeout(120)
                    return self.json(201,receive(films.lib.uploads,self.rfile,int(self.headers.get("Content-Length",0)),unquote(self.headers.get("X-Filename",""))))
                if (len(parts) == 4 and parts[:2] == ["api", "tutorials"] and parts[3] == "chunks"
                        and self.headers.get("Origin") in (None, f"http://{host}")
                        and self.headers.get_content_type() == "application/octet-stream"):
                    self.connection.settimeout(20)
                    length = int(self.headers.get("Content-Length", 0))
                    offset = int(parse_qs(url.query).get("offset", ["-1"])[0])
                    return self.json(200, tutorials.append(parts[2], offset, length, self.rfile))
                if (parts[:2] == ["api", "projects"] and self.headers.get("Origin") in (None, f"http://{host}")
                        and self.headers.get_content_type() == "application/octet-stream"):
                    self.connection.settimeout(60)
                    args = (self.rfile, int(self.headers.get("Content-Length", 0)), unquote(self.headers.get("X-Filename", "")))
                    if len(parts) == 4 and parts[3] == "assets":
                        return self.json(201, projects.asset(parts[2], *args))
                    raise FileNotFoundError
                if (len(parts) == 4 and parts[:2] == ["api", "jobs"] and parts[3] in ("evidence", "recording", "voice-upload")
                        and self.headers.get("Origin") in (None, f"http://{host}")
                        and self.headers.get_content_type() == "application/octet-stream"):
                    length = int(self.headers.get("Content-Length", 0))
                    version = int(parse_qs(url.query).get("version", ["0"])[0])
                    self.connection.settimeout(30)
                    if parts[3] in ("recording", "voice-upload"):
                        upload = jobs.upload_recording if parts[3] == "recording" else jobs.upload_voice
                        job = upload(parts[2], version, unquote(self.headers.get("X-Filename", "")), self.rfile, length)
                        return self.json(202, jobs.public(job["id"]))
                    asset = jobs.upload_evidence(parts[2], version, unquote(self.headers.get("X-Filename", "")),
                                                 self.rfile, length)
                    return self.json(201, asset)
                if self.headers.get("Origin") not in (None, f"http://{host}") or self.headers.get_content_type() != "application/json":
                    return self.json(403, {"error": "请从工作台提交操作。"})
                length = int(self.headers.get("Content-Length", 0))
                cover_request = len(parts) == 4 and parts[:2] in (["api", "jobs"], ["api", "films"]) and parts[3] == "cover"
                analysis_request = (len(parts) == 6 and parts[:3] == ["api", "douyin", "downloads"]
                                    and parts[4] == "analysis" and parts[5] in ("refine", "rewrite"))
                limit = (
                    MAX_REQUEST_BYTES if cover_request
                    else 8000000 if parts[:2] in (["api","films"],["api","skills"])
                    else 2_000_000 if parts[:2] == ["api", "model-settings"]
                    else 8_000_000 if parts == ["api", "jobs"] or (len(parts) == 4 and parts[:2] == ["api", "jobs"] and parts[3] in ("actions", "draft", "alignment"))
                    else 1_000_000 if parts[:2] == ["api", "projects"]
                    else 1_000_000 if parts[:2] == ["api", "tutorials"]
                    else 128_000 if parts[:2] == ["api", "douyin"]
                    else 16_000
                )
                if not 1 <= length <= limit:
                    raise ValueError("提交的内容为空或超出大小限制。")
                if cover_request or analysis_request:
                    self.connection.settimeout(130 if analysis_request else 30)
                data = json.loads(self.rfile.read(length))
                if not isinstance(data, dict):
                    raise ValueError("请求数据格式错误。")
                if cover_request:
                    if parts[1] == "films":
                        return self.json(200, films.design_cover(parts[2], data, jobs.ledger))
                    return self.json(200, jobs.design_cover(parts[2], data))
                if parts[:2] in (["api","skills"],["api","films"]):
                    try:
                        if parts==["api","skills","probe"]:
                            return self.json(200,probe_skill_model(model_provider,data["module"]))
                        if parts==["api","skills"]:
                            return self.json(201,films.derive(data,douyin))
                        if len(parts)==3 and parts[1]=="skills":
                            return self.json(200,films.lib.manage(parts[2],data))
                        if parts==["api","films"]:
                            return self.json(202,films.create(data))
                        if len(parts)==3 and parts[1]=="films":
                            films.action(parts[2],data)
                            return self.json(200,films.detail(parts[2]))
                    except (KeyError,TypeError,StopIteration,IndexError) as exc:
                        raise ValueError("请核对版本、文件与工程字段") from exc
                    raise FileNotFoundError
                if parts == ["api", "tutorials"]:
                    return self.json(201, tutorials.create())
                if len(parts) == 4 and parts[:2] == ["api", "tutorials"] and parts[3] == "export":
                    return self.json(200, tutorials.export(parts[2], data))
                if parts == ["api", "projects"]:
                    ref_id = data.get("referenceId")
                    profile = selected_reference(data, ref_id)
                    return self.json(201, projects.create(data, reference_profile=profile))
                if len(parts) == 4 and parts[:2] == ["api", "projects"]:
                    if parts[3] == "assets":
                        return self.json(201, projects.asset(parts[2], None, 0, "内置配乐"))
                    if parts[3] in ("edits", "runs", "cancel", "plans"):
                        if parts[3] == "plans":
                            data["target"] = "plan"
                        ref_id = data.get("referenceId") if parts[3] == "runs" and data.get("target") == "generate" else None
                        profile = selected_reference(data, ref_id)
                        return self.json(200, projects.mutate(parts[2], parts[3], data, reference_profile=profile))
                if parts == ["api", "usage", "rates"]:
                    return self.json(200, jobs.ledger.add_rate(data))
                if parts == ["api", "usage", "confirm"]:
                    return self.json(200, jobs.ledger.confirm(data))
                if parts == ["api", "model-settings", "models"]:
                    return self.json(200, model_provider.preview_models(data))
                if parts == ["api", "model-settings"]:
                    fallback = None
                    if "cover" in data:
                        try:
                            base_url, key, _ = image_connection(model_provider)
                            fallback = {"baseUrl": base_url, "apiKey": key}
                        except ValueError:
                            pass
                    return self.json(200, model_provider.save_settings(data, fallback))
                if parts == ["api", "cover-provider"]:
                    with model_provider.lock:
                        fallback = None
                        if not data.get("apiKey"):
                            try:
                                base_url, key, _ = image_connection(model_provider)
                                fallback = {"baseUrl": base_url, "apiKey": key}
                            except ValueError:
                                pass
                        model_provider.save_image_connection(data, fallback)
                    return self.json(200, image_service_info(model_provider))
                if parts == ["api", "douyin", "resolve"]:
                    return self.json(200, douyin.resolve_preview(data.get("input", "")))
                if parts == ["api", "douyin", "downloads"]:
                    return self.json(201, douyin.start_download(data.get("input", "")))
                if len(parts) == 5 and parts[:3] == ["api", "douyin", "downloads"] and parts[4] == "retry":
                    return self.json(200, douyin.retry_download(parts[3]))
                if len(parts) == 5 and parts[:3] == ["api", "douyin", "downloads"] and parts[4] == "cancel":
                    return self.json(200, douyin.cancel_download(parts[3]))
                if len(parts) == 5 and parts[:3] == ["api", "douyin", "downloads"] and parts[4] == "evidence":
                    return self.json(200, douyin.rebuild_evidence(parts[3]))
                if len(parts) == 5 and parts[:3] == ["api", "douyin", "downloads"] and parts[4] == "analyze":
                    return self.json(202, douyin.start_analysis(parts[3], model_id=data.get("modelId")))
                if len(parts) == 5 and parts[:3] == ["api", "douyin", "downloads"] and parts[4] == "analysis":
                    return self.json(200, douyin.update_analysis(parts[3], data))
                if analysis_request and parts[5] == "rewrite":
                    return self.json(200, douyin.rewrite_narration(parts[3], data))
                if analysis_request:
                    return self.json(
                        200,
                        douyin.refine_analysis(
                            parts[3],
                            data.get("section"),
                            data.get("instruction"),
                            model_id=data.get("modelId"),
                        ),
                    )
                if parts == ["api", "jobs"]:
                    ref_id = data.get("referenceId")
                    ref_snapshot = selected_reference(data, ref_id)
                    return self.json(201, jobs.create(data.get("url"), data.get("visualStyle"),
                                                     data.get("model"), data.get("reasoningEffort"),
                                                     data.get("sourceType"), data.get("text"), data.get("scenario"),
                                                     reference_profile=ref_snapshot,
                                                     reference_rewrite=data.get("referenceRewrite"),
                                                     production_mode=data.get("productionMode", "ai_voice"),
                                                     style_preset_id=data.get("stylePresetId"), use_script=data.get("useScript") is True,
                                                     defer_style=data.get("deferStyle") is True,
                                                     auto_recognize=data.get("autoRecognize") is True,
                                                     script_brief=data.get("scriptBrief", "")))
                if parts == ["api", "model-provider"]:
                    return self.json(200, model_provider.save_connection(data))
                if parts == ["api", "model-modules", "storyboard", "concurrency"]:
                    return self.json(200, model_provider.save_storyboard_concurrency(data))
                if len(parts) in (3, 4) and parts[:2] == ["api", "model-modules"]:
                    preview = len(parts) == 4 and parts[3] == "models" and data.get("preview")
                    provider = model_provider.module(parts[2], create=not preview)
                    if len(parts) == 3:
                        return self.json(200, provider.save_connection(data))
                    if parts[3] == "models":
                        return self.json(200, provider.discover(data))
                    if parts[3] == "visible":
                        return self.json(200, provider.save_visible_models(data))
                if parts == ["api", "voice-provider"]:
                    return self.json(200, model_provider.save_voice_settings(data))
                if parts == ["api", "model-provider", "models"]:
                    return self.json(200, model_provider.discover(data))
                if parts == ["api", "model-provider", "visible"]:
                    return self.json(200, model_provider.save_visible_models(data))
                if len(parts) == 4 and parts[:2] == ["api", "jobs"] and parts[3] == "actions":
                    ref_id = data.get("referenceId") if data.get("action") in ("generate_storyboard_text", "set_visual_style", "change_style") else None
                    profile = selected_reference(data, ref_id)
                    updated = jobs.action(parts[2], data, reference_profile=profile)
                    return self.json(200, {**updated, "canResume": can_resume(updated)})
                if len(parts) == 4 and parts[:2] == ["api", "jobs"] and parts[3] == "draft":
                    return self.json(200, jobs.save_draft(parts[2], data))
                if len(parts) == 4 and parts[:2] == ["api", "jobs"] and parts[3] == "alignment":
                    return self.json(200, jobs.check_alignment(parts[2], data))
            if method == "DELETE":
                if self.headers.get("Origin") not in (None, f"http://{host}"):
                    return self.json(403, {"error": "请从工作台提交操作。"})
                if len(parts) == 3 and parts[:2] == ["api", "films"]:
                    result = films.delete(parts[2])
                    jobs.ledger.safe(jobs.ledger.purge, parts[2])
                    return self.json(200, result)
                if len(parts) == 3 and parts[:2] == ["api", "tutorials"]:
                    return self.json(200, tutorials.delete(parts[2]))
                if len(parts) == 3 and parts[:2] == ["api", "jobs"]:
                    if (projects.store.folder(parts[2]) / "state.json").is_file():
                        return self.json(200, projects.delete(parts[2]))
                    return self.json(200, jobs.delete(parts[2]))
                if len(parts) == 4 and parts[:3] == ["api", "douyin", "downloads"]:
                    return self.json(200, douyin.delete_download(parts[3]))
            raise FileNotFoundError

        def handle_request(self, method):
            parts = urlsplit(self.path).path.strip("/").split("/")
            try:
                self.dispatch(method)
            except FileNotFoundError:
                self.json(404, {"error": "没有找到这个任务或产物。"})
            except Conflict as error:
                self.json(409, {"error": str(error)})
            except CoverServiceError as error:
                self.json(502, {"error": str(error)})
            except UploadTooLarge as error:
                self.json(413, {"error": str(error)})
            except ValueError as error:
                self.json(400, {"error": str(error)})
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception as error:
                if len(parts) >= 3 and parts[:2] == ["api", "jobs"]:
                    try:
                        jobs.append_log(parts[2], f"接口处理失败：{error}\n{traceback.format_exc()}")
                    except (OSError, FileNotFoundError):
                        pass
                if not self.wfile.closed:
                    self.json(500, {"error": "这项操作暂时没完成，打开任务日志查看详细信息。"})

        def do_GET(self):
            self.handle_request("GET")

        def do_POST(self):
            self.handle_request("POST")

        def do_DELETE(self):
            self.handle_request("DELETE")
    return Handler


def run(port, data, production=None):
    data.mkdir(parents=True, exist_ok=True)
    with (data / "server.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        static = data / "static"
        static.mkdir(exist_ok=True)
        build_web(static)
        watcher = watch_web(static)
        model_provider = ModelProvider(data)
        jobs = Jobs(data / "jobs", production or Production(model_provider.dashscope_key_path), model_provider,
                    prerender=production is None and os.getenv("VIDEO_FACTORY_PRERENDER", "1") != "0")
        douyin = DouyinLibrary(data / "douyin", model_provider=model_provider)
        previews = ThreadPoolExecutor(max_workers=1, thread_name_prefix="board-preview")
        handler = bind_handler(jobs, static, model_provider, douyin, previews)
        with ThreadingHTTPServer(("127.0.0.1", port), handler) as server:
            print(f"VidFlow 工作台 http://127.0.0.1:{server.server_port}", flush=True)
            lan = None
            config = data / "lan-address"
            if config.is_file():
                try:
                    address = IPv4Address(config.read_text().strip())
                    if not address.is_private or address.is_unspecified or address.is_loopback or address.is_reserved:
                        raise ValueError("请指定本机局域网 IPv4 地址")
                    lan = ThreadingHTTPServer((str(address), server.server_port), handler)
                    Thread(target=lan.serve_forever, daemon=True, name="workbench-lan").start()
                    print(f"局域网工作台 http://{address}:{server.server_port}（无登录保护）", flush=True)
                except (OSError, ValueError) as exc:
                    print(f"局域网监听未启用，仍可从本机访问：{exc}", flush=True)
            try:
                server.serve_forever()
            except KeyboardInterrupt:
                pass
            finally:
                if lan is not None:
                    lan.shutdown()
                    lan.server_close()
                watcher.terminate()
                watcher.wait()
                previews.shutdown(wait=True, cancel_futures=True)
                jobs.executor.shutdown(wait=True)
                if jobs.review_renderer:
                    jobs.review_renderer.shutdown()
                douyin.shutdown()
                jobs.ledger.close()
                douyin.ledger.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--data", type=Path, default=Path(os.getenv("VIDEO_FACTORY_DATA_DIR", ROOT / ".video-workbench")))
    args = parser.parse_args()
    run(args.port, args.data.resolve())
