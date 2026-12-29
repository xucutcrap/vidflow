"""Durable local jobs with script and visual review checkpoints."""
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from datetime import datetime, timezone
import json
import re
import hashlib
import io
import wave
from pathlib import Path
import shutil
import subprocess
import tempfile
import traceback
from threading import Event, RLock
import time
from uuid import uuid4
from urllib.parse import urlsplit

from . import collage, usage, direction, pace, quick_motion
from .commercial import VERSION as CINEMA_VERSION, narration_slice
from .cover_design import cover_inputs, generate_cover, image_connection
from .publication import COVER_FORMATS, approved_copy, cover_status, format_cover, video_details
from .contracts import can_resume, article_url, normalize, x_post_url, pasted_article, validate_draft, validate_script, validate_storyboard
from .styles import directed_style, resolve_style, video_preset_snapshot
from .picture_cache import ReviewRenderer
from .production import DEFAULT_SCRIPT_PROMPT, LEGACY_SCRIPT_PROMPT, ModelTimeout, Production
from .job_store import JobStore
from .media import build_timeline
from .model_provider import DEFAULT_SHOT_CONCURRENCY, MAX_SHOT_CONCURRENCY, DEFAULT_VOICE_MODEL, VOICE_CATALOG
from .evidence import ASSET_FILE, MAX_ASSETS, MAX_UPLOAD, ingest
from . import host_effects, recording
from .host_timeline import HOST_FRAMING_VERSION, compile_live, remap_host_beats, review_layout
from .reference_analyzer import compact_profile_summary, rebuild_reference_evidence
from .narration_rewrite import source_segments
from .replica import apply_layouts, checkpoint_path, compile_reference, fit_overlapping_text, is_text_shadow, validate_visuals, visuals_current
from .replica import reference_images, shot_render, upgrade_comic_profile
from .scenarios import (ACTIVE_SCENARIOS, DEFAULT_SCENARIO, EXPLAINER_ART, EXPLAINER_CINEMA_VERSION, LIVE_HOST,
                        REFERENCE_REPLICA, get_scenario, mount_cinema, recommend_sample,
                        sample_timeline as key_sample_timeline)


UPLOADED_VOICE = "uploaded_voice"
SHOT_EDITS = ("title", "visualAction", "camera")
SHOT_ACTIONS = ("retry_visual_shot", "redo_visual_shot", "approve_revised_key")


class Conflict(ValueError):
    pass


class Cancelled(Exception):
    pass


def now_ms():
    return round(time.time() * 1000)


def iso_time(value):
    return datetime.fromtimestamp(value / 1000, timezone.utc).isoformat()


def _has_fullscreen_host(board):
    return (any(scene.get("shotType") == "host" or scene.get("hostMode") == "full"
                for scene in (board or {}).get("scenes", []))
            or any(event.get("mode") == "full" for event in (board or {}).get("hostEvents", [])))


def upgrade_reference(root, profile, progress):
    """Run local measurements on new plans only. Do not publish to the library."""
    item = (profile or {}).get("referenceId")
    if direction.is_v3(profile) or not re.fullmatch(r"[a-f0-9]{32}", str(item)):
        return profile
    source = root / "douyin" / "items" / item
    video = source / "video.mp4"
    if not video.is_file() or source.is_symlink() or video.is_symlink() or (source / "keyframes").is_symlink():
        raise ValueError("无法读取旧参考片原件，请恢复原片或选择已分段的参考版本。")
    updated = rebuild_reference_evidence(profile, video, source / "keyframes", progress)
    updated["summary"] = compact_profile_summary(item, updated)
    return updated


def _style_summary(profile):
    if profile.get("kind") == "original":
        return {"kind": "original", "automatic": True, **profile["identity"]}
    if profile.get("kind") == "preset":
        return {"kind": "preset", "id": profile["presetId"], **profile["identity"]}
    return compact_profile_summary(profile.get("referenceId"), profile)


def _visual_selection(data, reference):
    preset_id = data.get("stylePresetId")
    automatic = data.get("autoStyle") is True
    if sum((preset_id is not None, reference is not None, automatic)) > 1:
        raise ValueError("请只选择一种画面风格。")
    profile = video_preset_snapshot(preset_id) if preset_id is not None else reference
    if profile is not None:
        compile_reference(profile)
    return profile, automatic


def _fit_replica_labels(scene, issues, inspect):
    """Try local typography changes before asking the model for a new drawing."""
    for _ in range(2):
        fitted = fit_overlapping_text(scene["replicaVisuals"], issues)
        if not fitted:
            break
        scene["replicaVisuals"] = fitted
        try:
            inspect()
        except ValueError as error:
            if not getattr(error, "layout_problems", None):
                raise
            issues = error.layout_problems
        else:
            return True
    return False


class Jobs:
    def script_provider(self):
        provider = self.model_provider
        return provider.module("script") if hasattr(provider, "module") else provider

    def storyboard_provider(self):
        provider = self.model_provider
        return provider.module("storyboard") if hasattr(provider, "module") else provider

    def _choose_storyboard_model(self, job, model_id=None, effort=None):
        if self.model_provider:
            choice = self.storyboard_provider().resolve_choice(
                model_id, effort if effort is not None else job.get("storyboardReasoningEffort", "high"))
            job.update(storyboardModelId=choice["id"], storyboardReasoningEffort=choice["effort"],
                       storyboardModelBaseUrl=choice["baseUrl"], storyboardModelApi=choice["api"])

    def shot_concurrency(self):
        read_setting = getattr(self.model_provider, "storyboard_concurrency", None)
        return read_setting() if read_setting else DEFAULT_SHOT_CONCURRENCY

    def __init__(self, root, production, model_provider=None, *, prerender=False):
        self.store = JobStore(root)
        self.root = self.store.root
        self.ledger = usage.Ledger(self.root, "job")
        self.production = production
        self.review_renderer = None
        self.model_provider = model_provider
        self.lock = RLock()
        self.cover_generations = set()
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="video")
        self.futures = {}
        self.cancel_events = {}
        self.running_processes = {}
        self.thumbnail_lock = RLock()
        self.framing_lock = RLock()
        queued = []
        for job in self.store.iter_jobs(recovering=True):
            self.ledger.safe(self.ledger.import_history, job)
            if job["stage"] == "storyboard" and job.get("storyboardPhase") == "art_generating":
                job.pop("artwork", None)
                job.update(status="review", storyboardPhase="text_review", version=job["version"] + 1,
                           progress=None, progressText=None, stageStartedAt=None, finishedAt=None,
                           cancelRequested=False, pauseRequested=False, error=None, produceAll=False)
                self.save(job)
            if job.get("stage") == "storyboard" and job.get("status") == "review" and not job.get("storyboardPhase"):
                job["storyboardPhase"] = "text_setup"
                self.save(job)
            if (job.get("productionMode") == "live_host" and job.get("stage") in ("storyboard", "preview", "final")
                    and job["status"] != "completed" and job.get("approvedTranscriptRevision")
                    and (job["stage"], job.get("storyboardPhase"), job["status"]) != ("storyboard", "text_setup", "review")
                    and _has_fullscreen_host(self._read_optional(job["id"], "storyboard-text.json"))):
                job.update(stage="storyboard", storyboardPhase="text_setup", status="review",
                           scenario=LIVE_HOST.public(), version=job["version"] + 1, progress=None,
                           sampleScene=None, pendingScene=None, stageStartedAt=None, finishedAt=None,
                           cancelRequested=False, pauseRequested=False, error=None)
                self.save(job)
                self.append_log(job["id"], "已保留实录和素材。旧分镜包含真人全屏，请重新拆解为内容主画面和真人圆窗。")
            if (job.get("productionMode") == "live_host" and not job.get("shotBatch")
                    and (job["stage"], job["status"], job.get("storyboardPhase")) == ("preview", "review", "complete")):
                try:
                    self._restore_live_previews(job)
                except (OSError, ValueError, KeyError, TypeError) as error:
                    self.append_log(job["id"], f"旧任务无法恢复逐镜预览：{error}")
            if job["status"] == "running":
                job = self.save({**job, "status": "failed", "error": "服务上次退出时任务未完成，可重试当前步骤。",
                           "finishedAt": now_ms(), "cancelRequested": False, "pauseRequested": False})
            if job["status"] == "queued":
                queued.append(job)
        if prerender:
            self.review_renderer = ReviewRenderer(production.pictures)
        for job in sorted(queued, key=lambda item: item.get("queuedAt", item.get("createdAt", 0))):
            self.submit(job["id"])

    # Keep the public Jobs interface used by production adapters and existing callers.
    def folder(self, job_id):
        return self.store.folder(job_id)

    def read(self, job_id):
        return self.store.read(job_id)

    def save(self, job):
        result = self.store.save(job)
        self.ledger.safe(usage.job_state, self.ledger, job)
        renderer = self.review_renderer
        if renderer:
            folder = self.folder(job["id"])
            reviewing = (job["stage"], job["status"]) == ("preview", "review")
            confirming = (job["stage"] == "final" and job["status"] in ("queued", "running")
                          and not job.get("pauseRequested") and not job.get("cancelRequested"))
            if reviewing:
                timeline = self._read_optional(job["id"], "timeline.json")
                if timeline:
                    with self.ledger.bind(job["id"], "preview"):
                        renderer.start(folder, timeline)
            elif renderer.folder == folder and not confirming:
                renderer.stop()
        return result

    def write_artifact(self, folder, name, data):
        self.store.write_artifact(folder, name, data)

    def _read_optional(self, job_id, name):
        return self.store.read_optional(job_id, name)

    def storyboard_artifact(self, job_id, scenes, *, job=None, host_events=None):
        """Calculate display timing from the saved narration and word timestamps."""
        folder = self.folder(job_id)
        result = {"scenes": scenes}
        try:
            job = self.read(job_id) if job is None else job
            if job.get("productionMode", "ai_voice") == "live_host":
                timeline = self._explainer_timeline(job, scenes, host_events)
                return {**result, "hostEvents": timeline["hostEventDrafts"],
                        "timing": [{"anchor": s["anchor"], "start": s["start"] / timeline["fps"],
                                    "end": s["end"] / timeline["fps"]} for s in timeline["scenes"]]}
            script = self._program_script(job)
            words = self._read_optional(job_id, "words.json")
            if script and words and (folder / "narration.wav").is_file():
                # Older storyboard artifacts may not contain a normalized offset.
                scenario = get_scenario(job.get("scenario"), job.get("sourceType"))
                if scenario:
                    validated = scenario.validate({"scenes": scenes}, script["narration"], self.evidence(job_id))
                else:
                    validated = validate_storyboard({"scenes": scenes}, script["narration"])
                timeline = self.production.timeline(script, validated, words, folder)
                result["timing"] = [{"anchor": s["anchor"], "start": s["start"] / timeline["fps"],
                                     "end": s["end"] / timeline["fps"]} for s in timeline["scenes"]]
        except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError):
            result["timingError"] = "暂时无法根据配音词戳对齐时间，请检查配音和口播。"
        return result

    def append_log(self, job_id, message):
        path = self.folder(job_id) / "log.txt"
        stamp = iso_time(now_ms())
        with self.lock:
            with path.open("a", encoding="utf-8") as stream:
                stream.write(f"[{stamp}] {message.rstrip()}\n")

    def submit(self, job_id):
        self.cancel_events[job_id] = Event()
        self.futures[job_id] = self.executor.submit(self.run, job_id)

    def create(self, url, selection=None, model_id=None, reasoning_effort="high", source_type=None,
               source_text=None, scenario_id=None, reference_profile=None, production_mode="ai_voice",
               reference_rewrite=None, style_preset_id=None, use_script=False,
               defer_style=False, script_brief="", auto_recognize=False):
        with self.lock:
            recorded_source = source_type == "recording"
            audio_source = source_type == "audio"
            if not isinstance(script_brief, str) or len(script_brief) > 500:
                raise ValueError("写稿要求最多 500 字。")
            if recorded_source and (production_mode != "live_host" or reference_rewrite is not None):
                raise ValueError("已有口播视频只能用于真人口播项目。")
            if (audio_source != (production_mode == UPLOADED_VOICE)
                    or (audio_source and reference_rewrite is not None)):
                raise ValueError("请为口播音频项目选择上传录音。")
            if style_preset_id is not None and (reference_profile is not None or reference_rewrite is not None):
                raise ValueError("请只选择一种画面风格。")
            draft = None
            if reference_rewrite is not None:
                if not isinstance(reference_rewrite, dict):
                    raise ValueError("口播改写稿格式错误。")
                original = source_segments(reference_profile, reference_rewrite.get("transcriptId"))
                lines = reference_rewrite.get("texts")
                if (not isinstance(lines, list) or len(lines) != len(original)
                        or any(not isinstance(line, str) or "\0" in line for line in lines)):
                    raise ValueError("改写稿段落与当前转写不匹配，请刷新后重试。")
                retained = [(before, after.strip()) for before, after in zip(original, lines) if after.strip()]
                title = ((reference_profile.get("sourceVideo") or {}).get("title") or "").strip()[:48]
                draft = validate_draft({"title": title if len(title) >= 2 else "参考片口播",
                                        "narration": "\n\n".join(after for _, after in retained)})
                if len(draft["narration"]) > 120_000:
                    raise ValueError("口播改写稿最多支持 120,000 字。")
                source_type = "text"
                source_text = "\n\n".join(before for before, _ in retained) if retained else "\n\n".join(original)
            if source_type not in (None, "text", "x", "url", "recording", "audio"):
                raise ValueError("请选择文章来源。")
            article = pasted_article(source_text) if source_type == "text" else None
            if use_script:
                if not article or reference_rewrite is not None:
                    raise ValueError("请粘贴已有口播稿。")
                draft = validate_draft({"title": article["title"][:48], "narration": article["text"]})
            url = "" if article or recorded_source or audio_source else (x_post_url(url) if source_type == "x" else article_url(url))
            if production_mode not in ("ai_voice", "live_host", UPLOADED_VOICE):
                raise ValueError("请选择有效的口播方式。")
            if production_mode == "live_host":
                scenario = LIVE_HOST if scenario_id in (None, LIVE_HOST.id) else None
            else:
                scenario = DEFAULT_SCENARIO if scenario_id is None else (
                    ACTIVE_SCENARIOS.get(scenario_id) if isinstance(scenario_id, str) and scenario_id != LIVE_HOST.id else None)
            if scenario is None:
                raise ValueError("请选择工作台支持的制作场景。")
            if selection is not None:
                raise ValueError("请从风格库或参考片库选择新项目的画面风格。")
            if style_preset_id is not None:
                reference_profile = video_preset_snapshot(style_preset_id)
            if reference_profile is not None:
                compile_reference(reference_profile)
            else:
                defer_style = True
            model = self.script_provider().resolve_choice(model_id, reasoning_effort) if self.model_provider and model_id else None
            job_id = uuid4().hex
            folder = self.folder(job_id)
            folder.mkdir()
            if article:
                if draft:
                    article["title"] = draft["title"]
                self.write_artifact(folder, "source-text.json", article)
            ref_summary = None
            if reference_profile:
                self.write_artifact(folder, "reference-style.json", reference_profile)
                ref_summary = _style_summary(reference_profile)
            created = now_ms()
            job = {"id": job_id, "usageFromStart": True, "url": url, "stage": "article", "status": "queued",
                   "version": 1, "progress": None, "draft": None, "sourceTitle": "", "sourceType": source_type or "url", "feedback": "",
                   "error": None, "visualStyle": None, "scenario": scenario.public(),
                   "deferStyle": defer_style, "autoRecognize": auto_recognize, "scriptBrief": script_brief.strip(),
                   "referenceProfile": ref_summary, "productionMode": production_mode, "createdAt": created,
                   "stageStartedAt": None, "stageDurations": {}, "finishedAt": None,
                   "stageHistory": [], "cancelRequested": False, "pendingScene": None, "draftRevision": 0}
            if model:
                job.update(modelId=model["id"], reasoningEffort=model["effort"],
                           modelBaseUrl=model["baseUrl"], modelApi=model["api"])
            if draft:
                self.write_artifact(folder, "article.json", article)
                self.write_artifact(folder, "draft-1.json", draft)
                self.write_artifact(folder, "draft-current.json", draft)
                job.update(stage="script", status="review", sourceTitle=article["title"], draft=draft,
                           draftRevision=1, defaultScriptPrompt=self._script_prompt(job, scenario))
            elif recorded_source:
                job.update(stage="recording", status="review", recordingPhase="awaiting_upload",
                           sourceTitle="真人口播")
            elif audio_source:
                job.update(stage="voice", status="review", voiceState="awaiting_upload", sourceTitle="口播音频")
            self.save(job)
            if ref_summary:
                label = "风格配方" if ref_summary.get("kind") == "preset" else "参考片"
                self.append_log(job_id, f"已绑定{label}：{ref_summary['name']}。")
            if draft:
                self.append_log(job_id, "已导入已有口播稿，等待审核。" if use_script else "已导入参考片改写稿，等待审核。")
                return job
            if recorded_source:
                self.append_log(job_id, "等待导入已有真人口播视频。")
                return job
            if audio_source:
                self.append_log(job_id, "等待导入口播音频。")
                return job
            self.append_log(job_id, "任务已加入队列。")
            self.submit(job_id)
            return job

    def list(self, *, summary=False):
        result = self.store.list(summary=summary)
        for item in result["jobs"]:
            stats = self.ledger.safe(self.ledger.brief, item["id"])
            if stats:
                item["usage"] = stats
        return result

    def public(self, job_id):
        job = self.read(job_id)
        job["canResume"] = can_resume(job)
        job["usage"] = self.ledger.safe(self.ledger.brief, job_id)
        if (self.review_renderer and self.review_renderer.folder == self.folder(job_id)
                and (job["stage"], job["status"]) == ("preview", "review")):
            job["pictureProgress"] = self.review_renderer.progress
        job.setdefault("productionMode", "ai_voice")
        if job["productionMode"] == UPLOADED_VOICE:
            job["voiceUploadLimits"] = {"bytes": recording.MAX_BYTES, "formats": recording.VOICE_FORMATS}
            if job.get("sourceType") == "audio" and job["stage"] == "voice" and job.get("voiceFull"):
                transcript = self._read_optional(job_id, "voice-transcript.json") or []
                job["voiceTranscript"] = [
                    {"text": segment["text"], "start": segment["words"][0]["begin_time"],
                     "end": segment["words"][-1]["end_time"],
                     "words": [{"text": word["text"], "begin_time": word["begin_time"]}
                               for word in segment["words"]]
                     if "".join(word["text"] for word in segment["words"]).strip() == segment["text"] else None}
                    for segment in transcript
                ]
        if job.get("productionMode", "ai_voice") == "live_host":
            job["scenario"] = LIVE_HOST.public()
            job["recording"] = self.recording_info(job_id, job=job)
            job.pop("recordingOperation", None)
        if job.get("scenario"):
            job["evidence"] = list(self.evidence(job_id).values())
            if job.get("storyboardPhase") in ("sample_review", "visual_generating", "complete"):
                job["keySample"] = self._read_optional(job_id, "key-sample.json")
            batch = job.pop("shotBatch", None)
            if batch and job.get("storyboardPhase") in ("visual_generating", "complete"):
                running = job["status"] == "running"
                job["shotProgress"] = {
                    "id": batch["id"], "concurrency": batch["concurrency"], "keyIndex": batch["keyIndex"],
                    "keyPending": batch.get("keyPending", False),
                    "audit": batch.get("audit") if running else None,
                    "shots": {
                        index: {"preview": item.get("preview"), "error": item.get("error"),
                                "edits": item.get("edits"),
                                "revision": {key: item["request"][key] for key in ("edits", "feedback")}
                                if "edits" in item.get("request", {}) else None,
                                "active": item.get("active") if running else None,
                                "queued": bool(item.get("request")) and not item.get("error")}
                        for index, item in batch["shots"].items()
                    },
                }
            return self._public_artifacts(job)
        style = self._read_optional(job_id, "style.json")
        if style and job.get("visualStyle"):
            if style.get("source") == "custom":
                job["visualStyleSelection"] = {"custom": {"filename": style["label"], "content": style["direction"]}}
            else:
                job["visualStyleSelection"] = {"styleId": style["styleId"]}
        if job.get("defaultScriptPrompt") == LEGACY_SCRIPT_PROMPT:
            job["defaultScriptPrompt"] = DEFAULT_SCRIPT_PROMPT
        if job.get("scriptPrompt") == LEGACY_SCRIPT_PROMPT:
            job["scriptPrompt"] = DEFAULT_SCRIPT_PROMPT
        return self._public_artifacts(job)

    def _public_artifacts(self, job):
        job_id = job["id"]
        for name, key in (("storyboard-text.json", "storyboardText"), ("style-sample.json", "styleSample")):
            if (key == "storyboardText" and job.get("productionMode") == "live_host"
                    and job.get("storyboardPhase") == "text_setup"):
                continue
            item = self._read_optional(job_id, name)
            if item:
                if name == "storyboard-text.json" and "timing" not in item and "timingError" not in item:
                    item = self.storyboard_artifact(job_id, item.get("scenes", []))
                if key == "storyboardText" and item.get("scenes"):
                    assets = {a["id"]: a for a in job.get("evidence", [])}
                    item["scenes"] = direction.normalize_board(item["scenes"], assets)
                job[key] = item
        timeline = (self._read_optional(job_id, "timeline.json")
                    if not job.get("scenario") or job["stage"] in ("preview", "final") else None)
        if timeline and (job.get("productionMode") != "live_host" or job["status"] == "completed"
                         or not _has_fullscreen_host(timeline)):
            job["timeline"] = timeline
        return job

    def recording_info(self, job_id, *, job=None):
        job = self.read(job_id) if job is None else job
        if job.get("productionMode", "ai_voice") != "live_host":
            raise FileNotFoundError
        revision = job.get("recordingRevision")
        media = None
        if revision:
            metadata = self._recording_metadata(job)
            base = f"/api/jobs/{job_id}/recording/{revision}/"
            # Per-frame detector data is only needed when compiling the timeline.
            metadata = {**metadata, "hostFraming": {k: v for k, v in metadata.get("hostFraming", {}).items()
                                                   if k in ("crop", "method")}}
            media = {**metadata, "videoUrl": base + "host.mp4", "audioUrl": base + "narration.wav"}
            if metadata.get("voiceEnhanced"):
                media["originalAudioUrl"] = base + "original.wav"
            if job.get("hostEffects"):
                effects = job["hostEffects"]
                media.update(effects=effects, trackingUrl=base + effects["id"] + ".json")
        return {"version": job["version"], "status": job["status"], "phase": job.get("recordingPhase"),
                "canAnalyze": host_effects.available(),
                "recordingRevision": revision, "transcriptRevision": job.get("transcriptRevision"),
                "pendingFilename": (job.get("recordingOperation") or {}).get("filename"),
                "media": media, "maxBytes": recording.MAX_BYTES, "maxSeconds": recording.MAX_SECONDS}

    def _recording_metadata(self, job):
        job_id, revision = job["id"], job["recordingRevision"]
        folder = self.folder(job_id) / "recordings" / revision
        name = f"recordings/{revision}/metadata.json"
        metadata = self._read_optional(job_id, name)
        if (metadata and "faceBoxes" not in metadata.get("hostFraming", {}) and job["status"] != "completed"
                and (folder / "host.mp4").is_file()):
            with self.framing_lock:
                metadata = self._read_optional(job_id, name) or metadata
                if "faceBoxes" not in metadata.get("hostFraming", {}) and (folder / "host.mp4").is_file():
                    metadata["hostFraming"] = recording.detect_host_framing(folder / "host.mp4", metadata)
                    self.write_artifact(folder, "metadata.json", metadata)
        return metadata

    def recording_file(self, job_id, revision, name):
        job = self.read(job_id)
        allowed = set(recording.MEDIA)
        if job.get("hostEffects"):
            identity = job["hostEffects"]["id"]
            allowed.update((identity + ".mp4", identity + ".json"))
        if (job.get("productionMode", "ai_voice") != "live_host" or revision != job.get("recordingRevision")
                or name not in allowed):
            raise FileNotFoundError
        return self.folder(job_id) / "recordings" / revision / name

    def transcript(self, job_id, *, job=None, approved=False):
        job = self.read(job_id) if job is None else job
        revision = job.get("approvedTranscriptRevision" if approved else "transcriptRevision")
        if job.get("productionMode", "ai_voice") != "live_host" or not revision:
            raise FileNotFoundError
        result = self._read_optional(job_id, f"recordings/{job['recordingRevision']}/transcripts/{revision}.json")
        if result is None:
            raise FileNotFoundError
        return result

    def upload_recording(self, job_id, version, filename, stream, length):
        if length > recording.MAX_BYTES:
            raise recording.UploadTooLarge("粗剪超过当前上传上限，请压缩或缩短后重新导入。")
        suffix = Path(filename).suffix.lower()
        if length < 1 or suffix not in (".mp4", ".mov") or "\0" in filename:
            raise ValueError("请选择非空的 MP4 或 MOV 粗剪。")
        filename = Path(filename).name[:240]

        def check():
            job = self.read(job_id)
            if (job.get("productionMode", "ai_voice") != "live_host" or job["stage"] != "recording"
                    or job["version"] != version or job.get("cancelRequested") or job.get("pauseRequested")):
                raise Conflict("当前任务状态已更新，请刷新后重新选择粗剪。")
            return job

        with self.lock:
            check()
            root = self.folder(job_id) / "recordings"
            root.mkdir(exist_ok=True)
            temporary = tempfile.NamedTemporaryFile(dir=root, prefix="upload-", delete=False)
        path = Path(temporary.name)
        try:
            with temporary, self.ledger.bind(job_id, "recording"), usage.track("导入真人粗剪"):
                remaining = length
                while remaining:
                    chunk = stream.read(min(remaining, 1024 * 1024))
                    if not chunk:
                        raise ValueError("粗剪上传中断，请重试。")
                    temporary.write(chunk)
                    remaining -= len(chunk)
            with self.lock:
                job = check()
                previous = job.get("recordingOperation")
                revision = uuid4().hex
                destination = root / revision
                destination.mkdir()
                path.replace(destination / f"original{suffix}")
                if previous and previous["kind"] == "prepare" and job["status"] != "running":
                    shutil.rmtree(root / previous["revision"], ignore_errors=True)
                job.update(usageCause="redo" if job.get("recordingRevision") else "first", recordingPhase="preparing", recordingOperation={"id": uuid4().hex, "kind": "prepare",
                           "revision": revision, "filename": filename, "suffix": suffix})
                return self._enqueue(job)
        finally:
            path.unlink(missing_ok=True)

    def upload_voice(self, job_id, version, filename, stream, length):
        if length > recording.MAX_BYTES:
            raise recording.UploadTooLarge("口播录音超过上传上限，请压缩或缩短后重新上传。")
        if length < 1 or Path(filename).suffix.lower() not in recording.VOICE_FORMATS or "\0" in filename:
            raise ValueError("请选择非空的 MP3、WAV、M4A、AAC 或 FLAC 录音文件。")

        def check():
            job = self.read(job_id)
            if (job.get("productionMode") != UPLOADED_VOICE or job["stage"] != "voice"
                    or job["version"] != version or job["status"] not in ("review", "failed", "paused", "cancelled")):
                raise Conflict("当前配音步骤已更新，请刷新后重新选择录音。")
            return job

        with self.lock:
            check()
            folder = self.folder(job_id)
            temporary = tempfile.NamedTemporaryFile(dir=folder, prefix="voice-upload-", delete=False)
        path = Path(temporary.name)
        try:
            with temporary:
                remaining = length
                while remaining:
                    chunk = stream.read(min(remaining, 1024 * 1024))
                    if not chunk:
                        raise ValueError("录音上传中断，请重试。")
                    temporary.write(chunk)
                    remaining -= len(chunk)
            with self.lock:
                job = check()
                path.replace(folder / "voice-upload")
                job.update(voiceUpload={"filename": Path(filename).name[:240]}, voiceState="processing_upload",
                           usageCause="redo" if job.get("voiceFull") else "first")
                return self._enqueue(job)
        finally:
            path.unlink(missing_ok=True)

    def _recording_action(self, job, data):
        action = data.get("action")
        job_id = job["id"]
        if action == "return_recording" and job["stage"] in ("storyboard", "preview", "final"):
            job.pop("recordingOperation", None)
            job.update(stage="recording", status="review", version=job["version"] + 1, finishedAt=None,
                       recordingPhase="transcript_review", error=None, progress=None)
            return self.save(job)
        effect_action = action in ("analyze_host", "set_host_effects", "dismiss_host_analysis")
        editing = job["stage"] == "storyboard" and job.get("storyboardPhase") == "text_review"
        reviewing = job["stage"] == "preview" and action in ("analyze_host", "dismiss_host_analysis")
        if job["stage"] != "recording" and not ((editing and effect_action) or reviewing):
            if effect_action or action in ("transcribe_recording", "manual_transcript", "save_transcript",
                                            "approve_transcript", "return_recording"):
                raise Conflict("请先进入录制步骤。")
            return None
        if effect_action:
            if not job.get("recordingRevision") or data.get("recordingRevision") != job["recordingRevision"]:
                raise Conflict("请先确认当前粗剪版本。")
            pending = job.get("recordingOperation")
            if pending and pending["kind"] != "analyze":
                raise Conflict("请先完成当前录制操作。")
            if action == "analyze_host":
                if reviewing and (job["status"] != "review" or
                                  not self._visuals_current(job, self._read_optional(job_id, "timeline.json") or {})):
                    raise Conflict("请先完成当前版本的全片预览。")
                if not host_effects.available():
                    raise ValueError("本机分析需要 macOS 12 或更高版本。")
                job.update(recordingPhase="analyzing", recordingOperation={"id": uuid4().hex, "kind": "analyze",
                           "revision": job["recordingRevision"]})
                return self._enqueue(job)
            if action == "set_host_effects":
                if not job.get("hostEffects") or any(type(data.get(k)) is not bool for k in ("cutout", "gestures")):
                    raise ValueError("请先完成人像分析并选择有效的效果。")
                effects = job["hostEffects"]
                background = data.get("background", "transparent") if data["cutout"] else "original"
                if data["cutout"] and background == "original":
                    raise ValueError("请选择抠像后的人像背景。")
                job["hostEffects"] = host_effects.with_background(
                    effects, background, data.get("color", effects.get("color", "#22675e")))
                job["hostEffects"]["gestures"] = data["gestures"] and effects["gestureCount"] > 0
            elif not pending:
                raise Conflict("没有需要取消的分析。")
            job.pop("recordingOperation", None)
            job.update(status="review", version=job["version"] + 1, error=None, progress=None, progressText=None,
                       recordingPhase="transcript_review" if job.get("transcriptRevision") else "ready_to_transcribe")
            return self.save(job)
        if action == "transcribe_recording":
            if not job.get("recordingRevision"):
                raise Conflict("请先导入并检查一条录制。")
            previous = job.get("recordingOperation")
            if previous and previous["kind"] == "prepare":
                shutil.rmtree(self.folder(job_id) / "recordings" / previous["revision"], ignore_errors=True)
            job.update(recordingPhase="transcribing", recordingOperation={"id": uuid4().hex, "kind": "transcribe",
                       "revision": job["recordingRevision"]})
            return self._enqueue(job)
        if action == "manual_transcript":
            if (job.get("status") in ("failed", "cancelled")
                    and (job.get("recordingOperation") or {}).get("kind") == "transcribe"):
                job.pop("recordingOperation")
                job.update(status="review", error=None, finishedAt=None)
            if not job.get("recordingRevision") or job.get("transcriptRevision") or job.get("recordingOperation"):
                raise Conflict("请先导入录制，或在已有的实录内手工校准。")
            self._save_transcript(job, {"config": {"engine": "manual"}, "segments": [], "rawSegments": []})
            job.update(recordingPhase="transcript_review", version=job["version"] + 1)
            return self.save(job)
        if action not in ("save_transcript", "approve_transcript"):
            return None
        if (not job.get("transcriptRevision") or job.get("recordingOperation", {}).get("kind") == "prepare"
                or data.get("recordingRevision") != job.get("recordingRevision")
                or data.get("transcriptRevision") != job.get("transcriptRevision")):
            raise Conflict("录制或实录版本已更新，请重新核对。")
        source = self.transcript(job_id, job=job)
        media = self.recording_info(job_id, job=job)["media"]
        approving = action == "approve_transcript"
        silences = data.get("silences", source.get("silences", []))
        segments = recording.validate_segments(data.get("segments", source["segments"]),
                                               round(media["duration"] * 1000), complete=approving, silences=silences)
        if approving and job.get("sourceType") == "recording":
            text = recording.transcript_text({"segments": segments})
            article = {**pasted_article(text), "title": job["sourceTitle"]}
            folder = self.folder(job_id)
            self.write_artifact(folder, "article.json", article)
            self.write_artifact(folder, "approved.json", {"title": article["title"], "narration": text})
        if segments != source["segments"] or silences != source.get("silences", []):
            source = self._save_transcript(job, {**source, "segments": segments, "silences": silences})
        job.update(version=job["version"] + 1, status="review", error=None, finishedAt=None,
                   recordingPhase="transcript_review")
        job.pop("recordingOperation", None)
        if approving:
            if job.get("approvedTranscriptRevision") != source["transcriptRevision"]:
                self._clear_visuals(job_id)
            job.update(approvedTranscriptRevision=source["transcriptRevision"], stage="storyboard",
                       storyboardPhase="text_setup", sampleScene=None, pendingScene=None)
            board = self._read_optional(job_id, "storyboard-text.json")
            style_changed = job.pop("recordingStyleChanged", False)
            if board and not style_changed and not _has_fullscreen_host(board):
                job["storyboardPhase"] = "text_review"
        return self.save(job)

    def _save_transcript(self, job, result):
        revision = (job.get("transcriptRevision") or 0) + 1
        recording_revision = job["recordingRevision"]
        folder = self.folder(job["id"]) / "recordings" / recording_revision / "transcripts"
        folder.mkdir(exist_ok=True)
        result = {**result, "recordingRevision": recording_revision, "transcriptRevision": revision}
        self.write_artifact(folder, f"{revision}.json", result)
        job["transcriptRevision"] = revision
        return result

    def _program_script(self, job):
        script = self._read_optional(job["id"], "approved.json")
        if job.get("productionMode", "ai_voice") == "live_host" and job.get("approvedTranscriptRevision"):
            script = {**script, "narration": recording.transcript_text(self.transcript(job["id"], job=job, approved=True))}
        return script

    def evidence(self, job_id):
        saved = self._read_optional(job_id, "evidence.json") or {}
        folder = self.folder(job_id) / "evidence"
        return {key: asset for key, asset in saved.items()
                if ASSET_FILE.fullmatch(asset["file"]) and (folder / asset["file"]).is_file()}

    def evidence_file(self, job_id, filename):
        if not ASSET_FILE.fullmatch(filename) or filename not in {
                asset["file"] for asset in self.evidence(job_id).values()}:
            raise FileNotFoundError
        return self.folder(job_id) / "evidence" / filename

    def design_cover(self, job_id, data):
        folder = self.folder(job_id)
        video = folder / "final.mp4"
        with self.lock:
            job = self.read(job_id)
            if job["status"] != "completed" or job["version"] != data.get("version"):
                raise Conflict("请在当前版本的成片交付页生成封面。")
            if job_id in self.cover_generations:
                raise Conflict("该任务的封面正在生成，请稍候。")
            video_revision = video.stat().st_mtime_ns
            style = data.get("format")
            if style is None:
                video_info = video_details(video, video_revision)
                style = "portrait" if video_info["height"] > video_info["width"] else "landscape"
            if not isinstance(style, str) or style not in COVER_FORMATS:
                raise ValueError("请选择抖音横版或竖版封面。")
            inputs = cover_inputs(data, self.evidence(job_id))
            connection = image_connection(self.model_provider)
            if not connection[1]:
                raise ValueError("请在模型设置中保存支持图像编辑的网关密钥，或配置独立图像服务。")
            self.cover_generations.add(job_id)
        try:
            with tempfile.TemporaryDirectory(prefix="cover-", dir=self.root) as work:
                with self.ledger.bind(job_id, "cover"), usage.track("定制封面", cause="redo" if format_cover(folder, style).exists() else "first"):
                    generated = generate_cover(video, *approved_copy(folder, job), Path(work), inputs, connection, style)
                with self.lock:
                    current = self.read(job_id)
                    if (current["status"] != "completed" or current["version"] != job["version"]
                            or video.stat().st_mtime_ns != video_revision):
                        raise Conflict("成片已更新，请在最新版本重新生成封面。")
                    generated.replace(format_cover(folder, style))
                    return cover_status(folder)
        finally:
            with self.lock:
                self.cover_generations.discard(job_id)

    def upload_evidence(self, job_id, version, filename, stream, length):
        def check(job):
            if (job["version"] != version or not job.get("scenario") or
                    (job["stage"], job["status"]) != ("storyboard", "review") or
                    job.get("storyboardPhase") not in ("text_setup", "text_review")):
                raise Conflict("请在当前任务的分镜编辑步骤上传素材。")
            assets = self._read_optional(job_id, "evidence.json") or {}
            if sum(not a.get("generated") for a in assets.values()) >= MAX_ASSETS:
                raise ValueError(f"每个任务最多上传 {MAX_ASSETS} 份素材。")
            return assets

        if not 1 <= length <= MAX_UPLOAD:
            raise ValueError("素材为空或超过 120 MB。")
        check(self.read(job_id))
        asset_id = uuid4().hex
        with tempfile.TemporaryDirectory(prefix="evidence-", dir=self.root) as tmp:
            temp = Path(tmp)
            source = temp / "upload"
            with source.open("wb") as file:
                remaining = length
                while remaining:
                    chunk = stream.read(min(remaining, 256 * 1024))
                    if not chunk:
                        raise ValueError("素材上传不完整，请重试。")
                    file.write(chunk)
                    remaining -= len(chunk)
            asset = ingest(source, temp, asset_id, filename)
            with self.lock:
                assets = check(self.read(job_id))
                folder = self.folder(job_id)
                destination = folder / "evidence"
                destination.mkdir(exist_ok=True)
                (temp / asset["file"]).replace(destination / asset["file"])
                try:
                    self.write_artifact(folder, "evidence.json", {**assets, asset_id: asset})
                except OSError:
                    (destination / asset["file"]).unlink(missing_ok=True)
                    raise
        return asset

    def drafts(self, job_id):
        folder = self.folder(job_id)
        drafts = []
        for path in folder.glob("draft-*.json"):
            try:
                version = int(path.stem.partition("-")[2])
                drafts.append({"version": version, **json.loads(path.read_text(encoding="utf-8"))})
            except (ValueError, OSError, json.JSONDecodeError):
                continue
        drafts.sort(key=lambda draft: draft["version"])
        return drafts

    def thumbnail(self, job_id, scene_index):
        job = self.read(job_id)
        if job.get("scenario") and job["stage"] not in ("preview", "final"):
            raise FileNotFoundError
        folder = self.folder(job_id)
        timeline_path = folder / "timeline.json"
        if not timeline_path.is_file():
            raise FileNotFoundError
        timeline = json.loads(timeline_path.read_text(encoding="utf-8"))
        scenes = timeline.get("scenes", [])
        if type(scene_index) is not int or not 0 <= scene_index < len(scenes):
            raise FileNotFoundError
        target = folder / f"scene-{scene_index:02d}.png"
        if not target.is_file():
            with self.thumbnail_lock:
                missing = [index for index in range(len(scenes)) if not (folder / f"scene-{index:02d}.png").is_file()]
                if missing:
                    shots = []
                    for index in missing:
                        scene = scenes[index]
                        if scene.get("cinema"):
                            cut = scene["cinema"][0]
                            action = cut["action"]
                            frame = round(cut["start"] + (cut["end"] - cut["start"] - 1) *
                                          min(.86, action["at"] + action["length"] * .8))
                        elif scene.get("beats"):
                            frame = min(scene["end"] - 1, scene["beats"][-1]["frame"] + 10)
                        else:
                            frame = min(scene["end"] - 1, scene["start"] + 8)
                        shots.append((folder / f"scene-{index:02d}.png", frame))
                    self.production.thumbnails(timeline_path, shots)
        return target

    def save_draft(self, job_id, data):
        with self.lock:
            job = self.read(job_id)
            if data.get("version") != job["version"]:
                raise Conflict("这个版本已更新，请核对页面上的最新结果。")
            if job["stage"] != "script" or job["status"] not in ("review", "failed", "cancelled"):
                raise Conflict("当前步骤无法保存口播稿。")
            draft = validate_draft({"title": data.get("title", ""), "narration": data.get("narration", "")})
            job["draft"] = draft
            self.write_artifact(self.folder(job_id), "draft-current.json", draft)
            return self.save(job)

    def _end_stage(self, job, stamp):
        started = job.get("stageStartedAt")
        if started:
            elapsed = max(0, round((stamp - started) / 1000))
            durations = dict(job.get("stageDurations", {}))
            durations[job["stage"]] = durations.get(job["stage"], 0) + elapsed
            job["stageDurations"] = durations
            history = list(job.get("stageHistory", []))
            history.append({"stage": job["stage"], "startedAt": started, "endedAt": stamp,
                            "durationSeconds": elapsed})
            job["stageHistory"] = history

    def _enqueue(self, job):
        stamp = now_ms()
        if self.model_provider and job.get("stage") == "script" and not job.get("modelId"):
            model = self.script_provider().resolve_choice(None, "high")
            job.update(modelId=model["id"], reasoningEffort=model["effort"],
                       modelBaseUrl=model["baseUrl"], modelApi=model["api"])
        job.pop("referenceDetail", None)
        job.update(status="queued", version=job["version"] + 1, error=None, progress=None, progressText=None,
                   stageStartedAt=None, cancelRequested=False, pauseRequested=False, finishedAt=None, queuedAt=stamp)
        self.save(job)
        self.append_log(job["id"], f"已排队：{job['stage']}。")
        self.submit(job["id"])
        return job

    def _explainer_timeline(self, job, scenes, host_events=None, *, ready=False, prior=False):
        folder = self.folder(job["id"])
        script = self._program_script(job)
        assets = self.evidence(job["id"])
        scenario = get_scenario(job["scenario"], job.get("sourceType"))
        scenes = scenario.validate({"scenes": scenes}, script["narration"], assets)
        if not prior:
            direction.verify_scenes(scenes, self._read_optional(job["id"], "reference-style.json"), ready=ready)
        used_assets = direction.scene_assets(scenes, assets)
        if job.get("productionMode", "ai_voice") == "live_host":
            transcript = self.transcript(job["id"], job=job, approved=True)
            media = self._recording_metadata(job)
            if job.get("hostEffects"):
                media = {**media, "hostEffects": job["hostEffects"], "gestures": self._host_gestures(job)}
            timeline, drafts = compile_live(script, scenes, transcript, media, used_assets, host_events)
            timeline["hostEventDrafts"] = drafts
        else:
            timeline = self.production.timeline(script, scenes, self._read_optional(job["id"], "words.json"), folder)
        timeline.update(scenario=job["scenario"], assets=used_assets)
        return timeline

    def _script_prompt(self, job, scenario):
        # A visual choice saved at creation does not override the author's writing brief.
        if job.get("deferStyle"):
            brief = job.get("scriptBrief", "")
            return DEFAULT_SCRIPT_PROMPT + ("\n\n本次写稿要求\n" + brief if brief else "")
        reference = self._read_optional(job["id"], "reference-style.json")
        if not reference:
            return scenario.script_prompt if scenario else DEFAULT_SCRIPT_PROMPT
        if reference.get("kind") in ("preset", "original"):
            return scenario.script_prompt if scenario == LIVE_HOST else DEFAULT_SCRIPT_PROMPT
        style = (reference.get("contracts") or {}).get("scriptPromptBlock") or ""
        name = (reference.get("identity") or {}).get("name") or "参考视频"
        return f"{scenario.script_prompt if scenario else REFERENCE_REPLICA.script_prompt}\n\n参考片《{name}》的口播规则\n{style}".strip()

    @staticmethod
    def _visuals_current(job, timeline):
        replica = bool(job.get("referenceProfile") or job["scenario"]["id"] == REFERENCE_REPLICA.id)
        if job.get("productionMode") == "live_host":
            if (timeline.get("recordingRevision") != job.get("recordingRevision")
                    or timeline.get("transcriptRevision") != job.get("approvedTranscriptRevision")
                    or _has_fullscreen_host(timeline)
                    or timeline.get("hostEffects") != job.get("hostEffects")
                    or timeline.get("hostFramingVersion") != HOST_FRAMING_VERSION):
                return False
        if replica:
            return visuals_current(timeline)
        return timeline.get("explainerCinemaVersion") == EXPLAINER_CINEMA_VERSION

    def check_alignment(self, job_id, data):
        """Read-only validation and frame-accurate alignment for an explainer storyboard draft."""
        with self.lock:
            job = self.read(job_id)
            if data.get("version") != job["version"]:
                raise Conflict("这个版本已更新，请核对页面上的最新结果。")
            scenario = get_scenario(job.get("scenario"), job.get("sourceType"))
            if not scenario:
                raise Conflict("仅当前 AI 科普任务支持分镜对齐检查。")
            if (job["stage"], job["status"]) != ("storyboard", "review") or job.get("storyboardPhase") not in ("text_setup", "text_review"):
                raise Conflict("请在分镜编辑阶段检查对齐。")
            script = self._program_script(job)
            words = self._read_optional(job_id, "words.json")
            live = job.get("productionMode", "ai_voice") == "live_host"
            if not script or not (job.get("approvedTranscriptRevision") if live else words):
                raise Conflict("当前口播或配音词戳不可用，请先确认配音。")
            timeline = self._explainer_timeline(job, data.get("scenes"), data.get("hostEvents"))
            fps = timeline["fps"]
            aligned = []
            scenes = timeline["scenes"]
            for i, scene in enumerate(scenes):
                stop = scenes[i + 1]["offset"] if i + 1 < len(scenes) else None
                spoken = narration_slice(script["narration"], scene["offset"], stop)
                beats = [{
                    "cue": beat["cue"],
                    "label": beat["label"],
                    "frame": beat["frame"],
                    "seconds": beat["frame"] / fps,
                    **({"value": beat["value"]} if "value" in beat else {}),
                    **({"rect": beat["rect"]} if "rect" in beat else {}),
                } for beat in scene["beats"]]
                aligned.append({
                    "index": i,
                    "anchor": scene["anchor"],
                    "offset": scene["offset"],
                    "start": scene["start"],
                    "end": scene["end"],
                    "startSeconds": scene["start"] / fps,
                    "endSeconds": scene["end"] / fps,
                    "duration": (scene["end"] - scene["start"]) / fps,
                    "spoken": spoken,
                    "beats": beats,
                })
            target, limit = pace.budget(timeline["frames"] / fps, requested_interval=job.get("requestedShotInterval"))
            evidence = sum(s["shotType"] == "evidence" for s in scenes)
            budget = {"target": target, "limit": limit, "drawings": len(scenes) - evidence, "evidence": evidence,
                      "short": [s["index"] + 1 for s in aligned if s["duration"] < 3]}
            return {
                **({"budget": budget} if not live else {}),
                "version": job["version"],
                "fps": fps,
                "frames": timeline["frames"],
                "duration": timeline["frames"] / fps,
                "scenes": aligned,
                "captions": timeline["captions"],
                **({"hostEvents": timeline["hostEvents"], "hostLayoutIssues": timeline["hostLayoutIssues"]} if live else {}),
            }

    def _clear_visuals(self, job_id):
        folder = self.folder(job_id)
        for name in ("storyboard-text.json", "key-sample.json", "timeline.json", "storyboard.json"):
            (folder / name).unlink(missing_ok=True)
        for path in folder.glob("scene-*.png"):
            path.unlink(missing_ok=True)
        for directory in ("shot-checkpoints", "shot-previews", "beat-checkpoints"):
            path = folder / directory
            if path.is_dir():
                shutil.rmtree(path)
        (folder / "redo-storyboard.json").unlink(missing_ok=True)

    def _shot_record(self, job_id, index, token):
        return self._read_optional(job_id, f"shot-previews/{index}-{token}.json")

    def _save_shot_preview(self, folder, index, scene, preview, spoken):
        token = uuid4().hex
        self.write_artifact(folder, f"shot-previews/{index}-{token}.json",
                            {"scene": scene, "timeline": preview, "spoken": spoken})
        return token

    def _restore_live_previews(self, job):
        """Index full previews made before live production supported per-shot playback."""
        job_id = job["id"]
        timeline = self._read_optional(job_id, "timeline.json")
        sample = self._read_optional(job_id, "key-sample.json")
        if not timeline or not sample or not self._visuals_current(job, timeline):
            return
        scenes = timeline["scenes"]
        key = sample["sceneIndex"]
        if not 0 <= key < len(scenes) or key_sample_timeline(timeline, key) != sample["timeline"]:
            return
        narration = self._program_script(job)["narration"]
        folder = self.folder(job_id)
        (folder / "shot-previews").mkdir(exist_ok=True)
        shots = {}
        for i, scene in enumerate(scenes):
            stop = scenes[i + 1]["offset"] if i + 1 < len(scenes) else None
            preview = key_sample_timeline({**timeline, "scenes": [scene]}, 0)
            token = self._save_shot_preview(folder, i, scene, preview, narration_slice(narration, scene["offset"], stop))
            shots[str(i)] = {"preview": token}
        job.update(shotBatch={"id": uuid4().hex, "keyIndex": key, "shots": shots,
                              "concurrency": self.shot_concurrency() if timeline.get("referenceRender") else 1},
                   savedShots={"count": len(shots), "total": len(shots)})
        self.save(job)

    def _sync_live_previews(self, job, timeline):
        """Keep saved previews in step with host placement and cross-cut key samples."""
        batch = job.get("shotBatch")
        directed = (timeline.get("referenceRender") or {}).get("version") == 3
        if not batch or (not directed and timeline.get("productionMode") != "live_host"):
            return
        for index, scene in enumerate(timeline["scenes"]):
            item = batch["shots"][str(index)]
            if not item.get("preview"):
                continue
            record = self._shot_record(job["id"], index, item["preview"])
            if (directed or batch.get("keyPending")) and index == batch["keyIndex"]:
                preview = key_sample_timeline(timeline, index)
            else:
                preview = key_sample_timeline({**timeline, "scenes": [scene]}, 0)
            if record and record["timeline"] != preview:
                item["preview"] = self._save_shot_preview(self.folder(job["id"]), index, scene, preview, record["spoken"])

    def shot_preview(self, job_id, index):
        job = self.read(job_id)
        batch = job.get("shotBatch") or {}
        item = batch.get("shots", {}).get(str(index), {})
        if job.get("storyboardPhase") not in ("visual_generating", "complete") or not item.get("preview"):
            raise FileNotFoundError
        record = self._shot_record(job_id, index, item["preview"])
        if not record:
            raise FileNotFoundError
        return {"version": item["preview"], "timeline": record["timeline"], "spoken": record.get("spoken", "")}

    def _shot_action(self, job, data):
        action = data["action"]
        job_id = job["id"]
        batch = job.get("shotBatch")
        stage, phase, status = job["stage"], job.get("storyboardPhase"), job["status"]
        in_batch = stage == "storyboard" and phase == "visual_generating"
        after_batch = stage == "preview" and status == "review" and phase == "complete"
        if (not batch or not (in_batch or after_batch) or job.get("pauseRequested")
                or job.get("cancelRequested")):
            raise Conflict("请在画面制作或审片时操作镜头。")
        index = data.get("sceneIndex")
        if type(index) is not int or str(index) not in batch["shots"]:
            raise ValueError("请选择一个有效镜头。")
        item = batch["shots"][str(index)]
        is_key = index == batch["keyIndex"]
        if status in ("failed", "paused", "cancelled", "review") and action != "approve_revised_key":
            self._choose_storyboard_model(job)
        if action == "approve_revised_key":
            if (not is_key or not batch.get("keyPending") or item.get("request") or item.get("error")
                    or data.get("preview") != item.get("preview")):
                raise Conflict("请先查看当前版本的关键镜头。")
            record = self._shot_record(job_id, index, item["preview"])
            if not record:
                raise Conflict("当前关键镜头试看不可用。")
            self.write_artifact(self.folder(job_id), "key-sample.json",
                                {"sceneIndex": index, "timeline": record["timeline"]})
            batch["keyPending"] = False
        elif action == "retry_visual_shot":
            if not item.get("error"):
                raise Conflict("当前镜头没有待重试的错误。")
            if item.get("preview") and not item.get("request"):
                item["request"] = {"feedback": item["error"]}
            item.pop("error")
            item["usageCause"] = "manual"
        else:
            if (not item.get("preview") or (item.get("request") and not item.get("error"))
                    or item.get("active") or data.get("preview") != item["preview"]):
                raise Conflict("请先查看当前版本的镜头，或等待正在进行的返修。")
            feedback, edits = data.get("feedback", ""), data.get("edits", {})
            if not isinstance(feedback, str) or len(feedback) > 500:
                raise ValueError("镜头意见最多 500 字。")
            if (not isinstance(edits, dict) or any(
                    key not in SHOT_EDITS or not isinstance(value, str) or len(value) > 500 or "\0" in value
                    or (key == "title" and not value.strip()) for key, value in edits.items())):
                raise ValueError("请填写有效的本镜标题、主体动作或机位，每项最多 500 字。")
            record = self._shot_record(job_id, index, item["preview"])
            if not record:
                raise Conflict("本镜预览不可用，请刷新镜头列表。")
            if record["scene"].get("direction") and not edits.get("visualAction", "ok").strip():
                raise ValueError("逐镜动作编排不能为空。")
            if record["scene"]["shotType"] == "evidence" and not edits:
                raise ValueError("请先修改本镜文案。调整真实素材或标注请返回分镜编辑。")
            item.pop("error", None)
            item["usageCause"] = "redo"
            item["request"] = {"edits": {key: value.strip() for key, value in edits.items()},
                               "feedback": feedback.strip()}
        if status in ("failed", "paused", "cancelled", "review"):
            if after_batch and (job.get("referenceProfile") or job["scenario"]["id"] == REFERENCE_REPLICA.id):
                batch["concurrency"] = self.shot_concurrency()
            job.update(stage="storyboard", storyboardPhase="visual_generating")
            return self._enqueue(job)
        job["version"] += 1
        return self.save(job)

    def _write_host_layout(self, job, data=None, *, extracted=None):
        """Recompose the reviewed artwork without redrawing any shots."""
        job_id = job["id"]
        timeline = self._read_optional(job_id, "timeline.json") or {}
        board = self._read_optional(job_id, "storyboard-text.json") or {}
        sample = self._read_optional(job_id, "key-sample.json")
        if (not board.get("scenes") or not sample or not self._visuals_current(job, timeline)):
            raise Conflict("请先完成当前版本的全片预览。")
        events = data.get("hostEvents") if data is not None else board.get("hostEvents")
        if not isinstance(events, list):
            raise ValueError("请提供有效的圆窗设置。")
        if extracted is not None:
            job["hostEffects"] = extracted
        elif data and "background" in data:
            if not job.get("hostEffects"):
                raise Conflict("请先在录制或分镜阶段完成本机抠像。")
            job["hostEffects"] = host_effects.with_background(job["hostEffects"], data["background"], data.get("color"))
        compiled = self._explainer_timeline(job, board["scenes"], events)
        for key in ("hostEvents", "hostEventDrafts", "hostLayoutIssues", "jointComposition", "hostEffects", "gestures"):
            if key in compiled:
                timeline[key] = compiled[key]
        timeline["hostClearances"] = review_layout(timeline)
        board["hostEvents"] = compiled["hostEventDrafts"]
        sample["timeline"] = key_sample_timeline(timeline, sample["sceneIndex"])
        folder = self.folder(job_id)
        self.write_artifact(folder, "storyboard-text.json", board)
        self.write_artifact(folder, "key-sample.json", sample)
        self._sync_live_previews(job, timeline)
        with self.thumbnail_lock:
            self.write_artifact(folder, "timeline.json", timeline)
            for cached in folder.glob("scene-*.png"):
                cached.unlink(missing_ok=True)

    def check_preview(self, job, timeline):
        if (direction.apply_review(timeline).get("styleReview") or {}).get("status") == "blocked":
            raise Conflict("仍有素材缺失，请先修正受影响的镜头。")
        sample = self._read_optional(job["id"], "key-sample.json")
        if (timeline.get("scenario") != job["scenario"] or not sample or
                key_sample_timeline(timeline, sample["sceneIndex"]) != sample["timeline"]):
            raise Conflict("关键镜头与全片预览不一致，请返回分镜重新确认。")
        if not self._visuals_current(job, timeline):
            raise Conflict("请先更新关键镜头试看，再确认导出。")

    def _explainer_action(self, job, data, reference_profile):
        action, phase = data.get("action"), job.get("storyboardPhase")
        job_id = job["id"]
        if action == "change_style":
            stage, status = job["stage"], job["status"]
            if not ((stage == "storyboard" and status == "review" and phase in ("key_setup", "sample_review"))
                    or (stage, status) in (("preview", "review"), ("final", "completed"))):
                raise Conflict("请在关键镜头、审片或交付页修改画面风格。")
            if not self._has_voice(job_id):
                raise Conflict("当前口播声音不可用，请返回口播步骤检查素材。")
            profile, automatic = _visual_selection(data, reference_profile)
            self._choose_storyboard_model(job)
            if profile is not None:
                self.write_artifact(self.folder(job_id), "reference-style.json", profile)
                job["referenceProfile"] = _style_summary(profile)
            elif not automatic:
                raise ValueError("请选择跟随创意、内置风格或参考片。")
            job.pop("shotBatch", None)
            job.update(stage="storyboard", storyboardPhase="text_generating", matchStyle=automatic,
                       feedback="", pendingScene=None, savedShots=None, requestedShotInterval=None)
            return self._enqueue(job)
        if (job["stage"], job["status"]) == ("storyboard", "review"):
            if action == "approve_storyboard_text" and phase == "text_review":
                timeline = self._explainer_timeline(job, data.get("scenes"), data.get("hostEvents"), ready=True)
                if data.get("produceAll") is True:
                    self._choose_storyboard_model(job)
                scenes = timeline["scenes"]
                artifact = {"scenes": scenes, "recommended": recommend_sample(scenes),
                            "timing": [{"anchor": scene["anchor"], "start": scene["start"] / timeline["fps"],
                                        "end": scene["end"] / timeline["fps"]} for scene in scenes]}
                if job.get("productionMode", "ai_voice") == "live_host":
                    artifact["hostEvents"] = timeline["hostEventDrafts"]
                    artifact["recommended"] = recommend_sample(scenes, timeline["hostEvents"])
                self.write_artifact(self.folder(job_id), "storyboard-text.json", artifact)
                (self.folder(job_id) / "key-sample.json").unlink(missing_ok=True)
                job.pop("shotBatch", None)
                if data.get("produceAll") is True:
                    # In automatic mode the full audit can check every cut together.
                    # A manually approved sample still has its own immutable checkpoint.
                    parallel = job.get("fastStoryboard") and all(
                        s.get("direction", {}).get("transition") == "cut" for s in scenes)
                    job.update(storyboardPhase="visual_generating" if parallel else "sample_generating",
                               sampleScene=artifact["recommended"], shotRevision=uuid4().hex,
                               produceAll=True, feedback="", savedShots=None)
                    if parallel:
                        job["shotConcurrency"] = self.shot_concurrency()
                    return self._enqueue(job)
                job.update(storyboardPhase="key_setup", version=job["version"] + 1, feedback="", produceAll=False)
                return self.save(job)
            if action == "generate_key_sample" and phase in ("key_setup", "sample_review"):
                record = self._read_optional(job_id, "storyboard-text.json") or {}
                index = data.get("sceneIndex", record.get("recommended"))
                if type(index) is not int or not 0 <= index < len(record.get("scenes", [])):
                    raise ValueError("请选择一个有效的关键镜头。")
                self._choose_storyboard_model(job)
                job.update(storyboardPhase="sample_generating", sampleScene=index, shotRevision=uuid4().hex, produceAll=False)
                return self._enqueue(job)
            if action == "approve_key_sample" and phase == "sample_review":
                sample = self._read_optional(job_id, "key-sample.json")
                if not sample:
                    raise Conflict("请先生成关键镜头试看。")
                self._choose_storyboard_model(job)
                if not self._visuals_current(job, sample["timeline"]):
                    job.update(storyboardPhase="sample_generating", sampleScene=sample["sceneIndex"])
                    return self._enqueue(job)
                job.pop("shotBatch", None)
                job.update(storyboardPhase="visual_generating", savedShots=None)
                if job.get("referenceProfile") or job["scenario"]["id"] == REFERENCE_REPLICA.id:
                    job["shotConcurrency"] = self.shot_concurrency()
                return self._enqueue(job)
            if action == "edit_storyboard_text" and phase in ("key_setup", "sample_review"):
                (self.folder(job_id) / "key-sample.json").unlink(missing_ok=True)
                job.update(storyboardPhase="text_review", version=job["version"] + 1)
                return self.save(job)
        if (action == "review_host" and job["stage"] == "final" and job["status"] in ("cancelled", "paused", "failed")
                and job.get("productionMode") == "live_host"):
            self._write_host_layout(job)
            job.update(stage="preview", status="review", version=job["version"] + 1,
                       error=None, progress=None, progressText=None, finishedAt=None)
            return self.save(job)
        if (job["stage"], job["status"]) == ("preview", "review") and action == "save_host_layout":
            if job.get("productionMode") != "live_host":
                raise Conflict("仅真人实录任务可以调整圆窗布局。")
            self._write_host_layout(job, data)
            job["version"] += 1
            return self.save(job)
        if (job["stage"], job["status"]) == ("preview", "review") and action == "approve":
            self.check_preview(job, self._read_optional(job_id, "timeline.json") or {})
            job.update(stage="final")
            return self._enqueue(job)
        if (job["stage"], job["status"]) == ("preview", "review") and action == "upgrade_visuals":
            record = self._read_optional(job_id, "storyboard-text.json") or {}
            if not record.get("scenes"):
                raise Conflict("请返回分镜编辑并确认分镜。")
            old_sample = self._read_optional(job_id, "key-sample.json") or {}
            index = old_sample.get("sceneIndex", record.get("recommended", 0))
            self._choose_storyboard_model(job)
            job.update(stage="storyboard", storyboardPhase="sample_generating", sampleScene=index)
            return self._enqueue(job)
        if action in ("generate_style_sample", "approve_style_sample", "approve_style", "upgrade_visuals"):
            raise Conflict("AI 科普任务需要确认关键镜头。")
        return None

    def action(self, job_id, data, *, reference_profile=None):
        with self.lock:
            job = self.read(job_id)
            action = data.get("action")
            if action == "generate_artwork" or data.get("artwork"):
                raise ValueError("分镜只支持 Vibe Motion。")
            job["usageCause"] = usage.action_cause(job, action)
            if data.get("version") != job["version"]:
                if not (action in SHOT_ACTIONS
                        and type(data.get("version")) is int and data["version"] < job["version"]
                        and data.get("batchId") and data["batchId"] == (job.get("shotBatch") or {}).get("id")):
                    raise Conflict("这个版本已更新，请核对页面上的最新结果。")
            stage, status = job["stage"], job["status"]
            scenario = get_scenario(job.get("scenario"), job.get("sourceType"))
            if action == "pause":
                if status == "queued":
                    future = self.futures.get(job_id)
                    if future and future.cancel():
                        job.update(status="paused", version=job["version"] + 1, stageStartedAt=None,
                                   pauseRequested=False, finishedAt=None)
                        self.save(job)
                        self.append_log(job_id, "排队中的任务已暂停。")
                        return job
                if status not in ("queued", "running"):
                    raise Conflict("这个任务当前不能暂停。")
                job.update(pauseRequested=True, version=job["version"] + 1)
                self.save(job)
                process = self.running_processes.get(job_id)
                if stage == "final" and process and process.poll() is None:
                    process.terminate()
                if stage == "storyboard" and job.get("storyboardPhase") == "visual_generating" and (
                        job.get("referenceProfile") or (scenario and scenario.id == REFERENCE_REPLICA.id)):
                    self.append_log(job_id, "收到暂停请求；停止在途绘制，保留已保存的镜头。")
                else:
                    self.append_log(job_id, "收到暂停请求；当前步骤结束后会暂停。")
                return job
            if action == "resume" and can_resume(job):
                # Final export reuses the approved timeline. run() revalidates it before rendering.
                if stage == "final" and not (self.folder(job_id) / "timeline.json").is_file():
                    raise Conflict("找不到已确认的时间线，请先恢复项目文件再重新导出。")
                return self._enqueue(job)
            if action == "cancel":
                if status not in ("queued", "running"):
                    raise Conflict("这个任务当前不能取消。")
                if status == "queued":
                    future = self.futures.get(job_id)
                    if future and future.cancel():
                        stamp = now_ms()
                        job.update(status="cancelled", version=job["version"] + 1, finishedAt=stamp,
                                    error=None, stageStartedAt=None, cancelRequested=False)
                        self.save(job)
                        self.append_log(job_id, "排队中的任务已取消。")
                        return job
                job.update(cancelRequested=True, version=job["version"] + 1)
                self.cancel_events.setdefault(job_id, Event()).set()
                process = self.running_processes.get(job_id)
                if process and process.poll() is None:
                    process.terminate()
                self.save(job)
                self.append_log(job_id, "收到取消请求；正在停止当前可中断步骤。")
                return job
            if action in SHOT_ACTIONS:
                return self._shot_action(job, data)
            if status in ("running", "queued"):
                raise Conflict("任务运行或排队时不能修改当前步骤。")
            if action == "set_visual_style":
                if not scenario or stage not in ("article", "script", "recording", "voice") or status != "review":
                    raise Conflict("请在口播或分镜设置中修改画面风格。")
                profile, automatic = _visual_selection(data, reference_profile)
                folder = self.folder(job_id)
                if automatic:
                    (folder / "reference-style.json").unlink(missing_ok=True)
                    job["referenceProfile"] = None
                elif profile is not None:
                    self.write_artifact(folder, "reference-style.json", profile)
                    job["referenceProfile"] = _style_summary(profile)
                else:
                    raise ValueError("请选择跟随创意、内置风格或参考片。")
                if stage == "recording":
                    job["recordingStyleChanged"] = True
                job.update(version=job["version"] + 1, deferStyle=True)
                return self.save(job)
            if job.get("productionMode", "ai_voice") == "live_host":
                result = self._recording_action(job, data)
                if result is not None:
                    return result
            if scenario:
                result = self._explainer_action(job, data, reference_profile)
                if result is not None:
                    return result
            if action == "replace_source" and status in ("review", "completed", "failed", "paused", "cancelled"):
                if job.get("sourceType") == "audio":
                    raise Conflict("请返回口播音频步骤更换录音。")
                source_type = data.get("sourceType")
                if source_type not in ("text", "x", "url"):
                    raise ValueError("请选择文章来源。")
                article = pasted_article(data.get("text")) if source_type == "text" else None
                url = "" if article else (x_post_url(data.get("url")) if source_type == "x" else article_url(data.get("url")))
                if article:
                    self.write_artifact(self.folder(job_id), "source-text.json", article)
                if scenario:
                    self._clear_visuals(job_id)
                    job.update(storyboardPhase=None, sampleScene=None, scriptPrompt=None, voiceFull=None, voicePreview=None)
                if job.pop("voiceUpload", None):
                    (self.folder(job_id) / "voice-upload").unlink(missing_ok=True)
                job.update(url=url, sourceType=source_type, sourceTitle="", draft=None,
                           approvedNarration=None, stage="article", feedback="", pendingScene=None)
                return self._enqueue(job)
            if action == "generate_script" and (
                (stage, status) == ("article", "review")
                or (stage == "script" and status in ("failed", "cancelled"))
            ):
                prompt = data.get("prompt")
                if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 3000:
                    raise ValueError("请输入 1–3000 字的口播提示词。")
                if self.model_provider:
                    model = self.script_provider().resolve_choice(data.get("model"), data.get("reasoningEffort", "high"))
                    job.update(modelId=model["id"], reasoningEffort=model["effort"],
                               modelBaseUrl=model["baseUrl"], modelApi=model["api"])
                job.update(scriptPrompt=prompt, stage="script", feedback="")
                return self._enqueue(job)
            if action == "regenerate" and stage == "script" and status in ("review", "failed", "cancelled") and job.get("draft") is not None:
                feedback = data.get("feedback") or ""
                if not isinstance(feedback, str) or len(feedback) > 500:
                    raise ValueError("改稿意见最多 500 字。")
                if "prompt" in data:
                    prompt = data["prompt"]
                    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 3000:
                        raise ValueError("请输入 1–3000 字的口播提示词。")
                    job["scriptPrompt"] = prompt
                if self.model_provider:
                    model = self.script_provider().resolve_choice(data.get("model"), data.get("reasoningEffort", job.get("reasoningEffort", "high")))
                    job.update(modelId=model["id"], reasoningEffort=model["effort"],
                               modelBaseUrl=model["baseUrl"], modelApi=model["api"])
                existing_draft = job.get("draft") or {}
                draft = validate_draft({"title": data.get("title", existing_draft.get("title", "")),
                                        "narration": data.get("narration", existing_draft.get("narration", ""))})
                self.write_artifact(self.folder(job_id), "draft-current.json", draft)
                job.update(draft=draft, feedback=feedback, stage="script")
                return self._enqueue(job)
            if action == "approve" and stage == "script" and status in ("review", "failed", "cancelled") and job.get("draft") is not None:
                existing_draft = job.get("draft") or {}
                draft = validate_script({"title": data.get("title", existing_draft.get("title", "")),
                                         "narration": data.get("narration", existing_draft.get("narration", ""))})
                if "visualStyle" in data and not scenario:
                    style = resolve_style(data["visualStyle"])
                    self.write_artifact(self.folder(job_id), "style.json", style)
                    job["visualStyle"] = {key: style[key] for key in ("label", "source", "skillId", "styleId") if key in style}
                previous_mode = job.get("productionMode", "ai_voice")
                if "productionMode" in data and scenario and data["productionMode"] != previous_mode:
                    if (data["productionMode"] not in ("ai_voice", "live_host", UPLOADED_VOICE)
                            or job.get("recordingRevision") or (job.get("voiceFull") and previous_mode != UPLOADED_VOICE)):
                        raise Conflict("已有录制或配音，请先返回改稿。")
                    live = data["productionMode"] == "live_host"
                    next_scenario = LIVE_HOST if live else DEFAULT_SCENARIO if scenario == LIVE_HOST else scenario
                    job.update(productionMode=data["productionMode"], scenario=next_scenario.public())
                uploaded = job.get("productionMode") == UPLOADED_VOICE
                retained = (job.get("voiceFull") if uploaded and previous_mode == UPLOADED_VOICE
                            and draft["narration"] == job.get("approvedNarration") and self._has_voice(job_id) else None)
                if job.pop("voiceUpload", None):
                    (self.folder(job_id) / "voice-upload").unlink(missing_ok=True)
                if previous_mode == UPLOADED_VOICE and not retained:
                    job["voiceFull"] = None
                self.write_artifact(self.folder(job_id), "approved.json", draft)
                self.write_artifact(self.folder(job_id), "draft-current.json", draft)
                job.update(draft=draft, approvedNarration=draft["narration"])
                if job.get("productionMode", "ai_voice") == "live_host":
                    job.update(stage="recording", status="review", version=job["version"] + 1,
                               recordingPhase="transcript_review" if job.get("transcriptRevision")
                               else "ready_to_transcribe" if job.get("recordingRevision") else "awaiting_upload",
                               error=None, feedback="", progress=None, stageStartedAt=None)
                    job.pop("approvedTranscriptRevision", None)
                    return self.save(job)
                job.update(stage="voice", status="review", version=job["version"] + 1,
                           voiceState="full_ready" if retained else "awaiting_upload" if uploaded else "choose",
                           voicePreview=None, voiceFull=retained, voicePrevious=False,
                           feedback="", error=None, progress=None, stageStartedAt=None)
                return self.save(job)
            if (stage, status) == ("voice", "review"):
                if action == "save_voice_transcript":
                    if (job.get("sourceType") != "audio" or job.get("productionMode") != UPLOADED_VOICE
                            or job.get("voiceState") != "full_ready" or not job.get("voiceFull")):
                        raise Conflict("请先完成口播录音识别。")
                    segments = self._edited_voice_transcript(job, data, draft=True)
                    self.write_artifact(self.folder(job_id), "voice-transcript.json", segments)
                    job.update(version=job["version"] + 1, error=None)
                    return self.save(job)
                if action == "preview_voice" and job.get("productionMode") != UPLOADED_VOICE:
                    voice, seconds = data.get("voice"), data.get("seconds")
                    model = data.get("model") or (self.model_provider.voice_public()["model"]
                                                 if self.model_provider else DEFAULT_VOICE_MODEL)
                    supported = any(item["model"] == model and item["id"] == voice for item in VOICE_CATALOG["voices"])
                    if not supported or type(seconds) is not int or seconds not in (5, 10):
                        raise ValueError("请选择有效的模型、声音和试听时长。")
                    job.update(voiceConfig={"model": model, "voice": voice, "seconds": seconds},
                               voiceState="previewing", voicePreview=None, voiceFull=None)
                    return self._enqueue(job)
                if action == "generate_voice" and job.get("productionMode") != UPLOADED_VOICE:
                    if not job.get("voicePreview") or job.get("voiceState") not in ("preview_ready", "full_ready"):
                        raise Conflict("请先生成并试听当前声音。")
                    job.update(voiceState="generating", voiceFull=None)
                    return self._enqueue(job)
                if action == "approve_voice":
                    if job.get("voiceState") != "full_ready" or not job.get("voiceFull") or not self._has_voice(job_id):
                        raise Conflict("请先准备完整配音并确认。")
                    if job.get("productionMode") == UPLOADED_VOICE:
                        choice = data.get("voiceAudioChoice", job.get("voiceAudioChoice", "enhanced"))
                        if choice not in ("enhanced", "original"):
                            raise ValueError("请选择增强版或原声。")
                        folder = self.folder(job_id)
                        enhanced = folder / "narration-enhanced.wav"
                        original = folder / "narration-original.wav"
                        if not original.is_file():
                            raise Conflict("原声文件不可用，请重新上传录音。")
                        if not enhanced.is_file():
                            shutil.copyfile(folder / "narration.wav", enhanced)
                    if job.get("sourceType") == "audio":
                        self._approve_voice_transcript(job, data)
                    if job.get("productionMode") == UPLOADED_VOICE:
                        source = enhanced if choice == "enhanced" else original
                        with tempfile.NamedTemporaryFile(dir=folder, prefix="voice-choice-", delete=False) as temp:
                            temp_path = Path(temp.name)
                        try:
                            shutil.copyfile(source, temp_path)
                            temp_path.replace(folder / "narration.wav")
                        finally:
                            temp_path.unlink(missing_ok=True)
                        job["voiceAudioChoice"] = choice
                    if scenario:
                        self._clear_visuals(job_id)
                    job.update(stage="storyboard", status="review", version=job["version"] + 1,
                               storyboardPhase="text_setup", feedback="", voiceState="approved", error=None, progress=None)
                    return self.save(job)
            if action == "generate_storyboard_text" and (stage, status) == ("storyboard", "review"):
                if scenario and job.get("storyboardPhase") not in ("text_setup", "text_review"):
                    raise Conflict("请先返回分镜编辑。")
                if (job.get("productionMode") == "live_host" and job.get("storyboardPhase") == "text_setup"
                        and "scenes" in data):
                    raise Conflict("请先用模型拆解生成分镜。")
                profile, automatic = _visual_selection(data, reference_profile)
                interval = None
                if scenario and data.get("matchReferencePace") is True:
                    selected = profile if automatic or profile is not None else self._read_optional(job_id, "reference-style.json")
                    interval = pace.reference_interval(selected)
                self._choose_storyboard_model(job, data.get("model"), data.get("reasoningEffort", "high"))
                if "scenes" in data:
                    approved = self._program_script(job)
                    scenes = (scenario.validate({"scenes": data["scenes"]}, approved["narration"], self.evidence(job_id))
                              if scenario else validate_storyboard({"scenes": data["scenes"]}, approved["narration"]))
                    self.write_artifact(self.folder(job_id), "storyboard-text.json",
                                        self.storyboard_artifact(job_id, scenes, host_events=data.get("hostEvents")))
                feedback = data.get("feedback", "")
                if not isinstance(feedback, str) or len(feedback) > 500:
                    raise ValueError("修改意见最多 500 字。")
                if profile is not None:
                    self.write_artifact(self.folder(job_id), "reference-style.json", profile)
                    job["referenceProfile"] = _style_summary(profile)
                if scenario:
                    saved = job.get("referenceProfile") or {}
                    job["matchStyle"] = automatic or bool(saved.get("automatic"))
                job["fastStoryboard"] = bool(scenario and job.get("productionMode") != "live_host"
                                              and data.get("fastStoryboard") is True)
                job.update(storyboardPhase="text_generating", feedback=feedback, requestedShotInterval=interval)
                return self._enqueue(job)
            if action == "approve_storyboard_text" and (stage, status) == ("storyboard", "review") and job.get("storyboardPhase") == "text_review":
                approved = self._read_optional(job_id, "approved.json")
                scenes = validate_storyboard({"scenes": data.get("scenes")}, approved["narration"])
                self.write_artifact(self.folder(job_id), "storyboard-text.json", self.storyboard_artifact(job_id, scenes))
                job.update(storyboardPhase="style", version=job["version"] + 1, feedback="")
                return self.save(job)
            if action == "edit_storyboard_text" and (stage, status) == ("storyboard", "review") and job.get("storyboardPhase") in ("style", "sample_review"):
                job.update(storyboardPhase="text_review", version=job["version"] + 1)
                return self.save(job)
            if action == "generate_style_sample" and (stage, status) == ("storyboard", "review") and job.get("storyboardPhase") in ("style", "sample_review"):
                style = resolve_style(data.get("visualStyle"))
                self._choose_storyboard_model(job)
                self.write_artifact(self.folder(job_id), "style.json", style)
                job["visualStyle"] = {key: style[key] for key in ("label", "source", "skillId", "styleId") if key in style}
                job.update(storyboardPhase="sample_generating")
                return self._enqueue(job)
            if action == "approve_style_sample" and (stage, status) == ("storyboard", "review") and job.get("storyboardPhase") == "sample_review":
                sample = self._read_optional(job_id, "style-sample.json")
                if not sample:
                    raise Conflict("请先生成画风试看。")
                self._choose_storyboard_model(job)
                # A pre-upgrade sample must be seen again before it can seed a new production.
                next_phase = "visual_generating" if sample.get("design", {}).get("cinema") or not hasattr(self.production, "commercial_scene") else "sample_generating"
                job.update(storyboardPhase=next_phase)
                return self._enqueue(job)
            if action == "approve_style" and (stage, status) == ("storyboard", "review"):
                if not self._has_voice(job_id):
                    raise Conflict("请先生成并确认完整配音。")
                style = resolve_style(data.get("visualStyle"))
                self._choose_storyboard_model(job, data.get("model"), data.get("reasoningEffort", "high"))
                self.write_artifact(self.folder(job_id), "style.json", style)
                job["visualStyle"] = {key: style[key] for key in ("label", "source", "skillId", "styleId") if key in style}
                job.update(storyboardPhase="complete", feedback="", pendingScene=None)
                return self._enqueue(job)
            if (action == "return_voice" and job.get("productionMode", "ai_voice") in ("ai_voice", UPLOADED_VOICE)
                    and stage in ("storyboard", "preview", "final") and status in ("review", "completed", "failed", "paused", "cancelled")):
                if not self._has_voice(job_id):
                    raise Conflict("当前配音不可用，无法返回编辑。")
                if job.get("productionMode") == UPLOADED_VOICE:
                    job.update(stage="voice", status="review", version=job["version"] + 1,
                               voiceState="full_ready", error=None, progress=None, stageStartedAt=None,
                               finishedAt=None, pendingScene=None)
                    return self.save(job)
                preview = job.get("voicePreview") or {}
                full = job.get("voiceFull") or {}
                config = job.get("voiceConfig") or {}
                same = bool(preview and full and all(preview.get(key) == full.get(key) == config.get(key) for key in ("model", "voice", "seconds")))
                preview_exists = (self.folder(job_id) / "voice-preview.wav").is_file()
                job.update(stage="voice", status="review", version=job["version"] + 1,
                           voiceState="full_ready" if same and preview_exists else "choose", voicePrevious=True,
                           error=None, progress=None, stageStartedAt=None, finishedAt=None, pendingScene=None)
                if not same or not preview_exists:
                    job.update(voicePreview=None, voiceFull=None)
                return self.save(job)
            if action == "return_style" and stage in ("storyboard", "preview", "final") and status in ("review", "completed", "failed", "paused", "cancelled"):
                if not self._has_voice(job_id):
                    raise Conflict("当前配音不可用，请返回配音步骤重新生成。")
                batch = job.get("shotBatch")
                record = self._read_optional(job_id, "storyboard-text.json")
                if batch and stage == "storyboard" and record:
                    for index, item in batch["shots"].items():
                        if item.get("edits"):
                            record["scenes"][int(index)].update(item["edits"])
                    self.write_artifact(self.folder(job_id), "storyboard-text.json", record)
                if job.get("productionMode") == "live_host" and _has_fullscreen_host(record):
                    record = None
                job.pop("matchStyle", None)
                job.pop("produceAll", None)
                job.update(stage="storyboard", status="review", version=job["version"] + 1,
                           storyboardPhase=("text_review" if scenario else "style") if record else "text_setup",
                           error=None, progress=None, stageStartedAt=None, finishedAt=None, pendingScene=None)
                return self.save(job)
            if action in ("approve", "upgrade_visuals") and (stage, status) == ("preview", "review"):
                timeline = self._read_optional(job_id, "timeline.json") or {}
                if hasattr(self.production, "commercial_scene") and timeline.get("cinemaVersion") != CINEMA_VERSION:
                    self._choose_storyboard_model(job)
                    job.update(stage="storyboard", storyboardPhase="complete", feedback="", pendingScene=None)
                    return self._enqueue(job)
                if action == "approve":
                    job.update(stage="final")
                    return self._enqueue(job)
            if action == "return_prompt" and stage in ("script", "voice", "recording", "storyboard", "preview", "final") and status in ("review", "completed", "failed", "paused"):
                if job.get("sourceType") == "audio":
                    raise Conflict("请返回口播音频步骤校对文字。")
                if job.get("sourceType") == "recording":
                    raise Conflict("请返回实录步骤校对口播。")
                if not self._read_optional(job_id, "article.json"):
                    raise Conflict("文章内容不可用，无法返回提示词。")
                job.update(stage="article", status="review", version=job["version"] + 1,
                           defaultScriptPrompt=self._script_prompt(job, scenario),
                           error=None, progress=None, finishedAt=None)
                return self.save(job)
            if action == "return_script" and stage in ("voice", "recording", "storyboard", "preview", "final") and status in ("review", "completed", "failed", "paused", "cancelled"):
                if job.get("sourceType") == "audio":
                    raise Conflict("请返回口播音频步骤校对文字。")
                if job.get("sourceType") == "recording":
                    raise Conflict("请返回实录步骤校对口播。")
                approved = self._read_optional(job_id, "approved.json") or job["draft"]
                job.update(stage="script", status="review", version=job["version"] + 1,
                           draft=approved, error=None, progress=None, finishedAt=None)
                self.write_artifact(self.folder(job_id), "draft-current.json", approved)
                return self.save(job)

            if action in ("redo_storyboard", "change_style") and (stage, status) == ("preview", "review"):
                feedback = data.get("feedback") or ""
                if not isinstance(feedback, str) or len(feedback) > 500:
                    raise ValueError("画面意见最多 500 字。")
                self._choose_storyboard_model(job)
                if action == "change_style":
                    selection = data.get("visualStyle")
                    style = resolve_style(selection)
                    self.write_artifact(self.folder(job_id), "style.json", style)
                    job["visualStyle"] = {key: style[key] for key in ("label", "source", "skillId", "styleId") if key in style}
                job.update(stage="storyboard", storyboardPhase="text_generating" if scenario else "complete",
                           feedback=feedback, pendingScene=None, requestedShotInterval=None)
                job.pop("shotBatch", None)
                return self._enqueue(job)
            if action == "redo_scene" and (stage, status) == ("preview", "review"):
                index = data.get("sceneIndex")
                timeline = self._read_optional(job_id, "timeline.json") or {}
                if type(index) is not int or not 0 <= index < len(timeline.get("scenes", [])):
                    raise ValueError("请选择一个有效镜头。")
                feedback = data.get("feedback") or ""
                if not isinstance(feedback, str) or len(feedback) > 500:
                    raise ValueError("镜头意见最多 500 字。")
                self._choose_storyboard_model(job)
                job.pop("shotBatch", None)
                job.update(stage="storyboard", pendingScene=index, feedback=feedback)
                if scenario:
                    job.update(storyboardPhase="scene_redo", shotRevision=uuid4().hex)
                return self._enqueue(job)
            if action == "retry" and status == "failed":
                if stage == "script" and self.model_provider:
                    model = self.script_provider().resolve_choice(None, job.get("reasoningEffort", "high"))
                    job.update(modelId=model["id"], modelBaseUrl=model["baseUrl"], modelApi=model["api"])
                if stage == "storyboard" and not job.get("recordingOperation"):
                    self._choose_storyboard_model(job)
                if job.get("shotBatch") and job.get("storyboardPhase") == "visual_generating":
                    for item in job["shotBatch"]["shots"].values():
                        error = item.pop("error", None)
                        if error and item.get("preview") and not item.get("request"):
                            item["request"] = {"feedback": error}
                return self._enqueue(job)
            raise Conflict("这一步当前无法执行此操作。")

    def delete(self, job_id):
        with self.lock:
            job = self.read(job_id)
            if job["status"] in ("running", "queued") or job_id in self.cover_generations:
                raise Conflict("任务暂停或结束、封面生成完成后才能删除。")
            folder = self.folder(job_id)
            if self.review_renderer and self.review_renderer.folder == folder:
                self.review_renderer.stop()
            self.cancel_events.pop(job_id, None)
            self.futures.pop(job_id, None)
            self.running_processes.pop(job_id, None)
            shutil.rmtree(folder)
            self.ledger.safe(self.ledger.purge, job_id)
            return {"id": job_id, "deleted": True}

    def _has_voice(self, job_id):
        job = self.read(job_id)
        if job.get("productionMode", "ai_voice") == "live_host":
            return bool(job.get("approvedTranscriptRevision") and job.get("recordingRevision"))
        if job.get("productionMode") == UPLOADED_VOICE and not job.get("voiceFull"):
            return False
        folder = self.folder(job_id)
        return (folder / "narration.wav").is_file() and (folder / "words.json").is_file()

    def update(self, job_id, **changes):
        with self.lock:
            job = self.read(job_id)
            return self.save({**job, **changes})

    def _cancelled(self, job_id):
        event = self.cancel_events.get(job_id)
        job = self.read(job_id)
        return bool((event and event.is_set()) or job.get("cancelRequested"))

    def _check_cancel(self, job_id):
        if self._cancelled(job_id):
            raise Cancelled("任务已取消。")

    def _drawing_stopped(self, job_id):
        job = self.read(job_id)
        event = self.cancel_events.get(job_id)
        return job.get("pauseRequested") or job.get("cancelRequested") or (event is not None and event.is_set())

    def _draw_remaining(self, job_id, targets, draw, report):
        """Keep a bounded set of independent shots in flight."""
        workers = min(self.read(job_id).get("shotConcurrency", DEFAULT_SHOT_CONCURRENCY), MAX_SHOT_CONCURRENCY)
        waiting = iter(targets)
        errors = {}
        active = {}
        with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="shot") as pool:
            while True:
                while len(active) < workers and not self._drawing_stopped(job_id):
                    index = next(waiting, None)
                    if index is None:
                        break
                    active[usage.submit(pool, draw, index)] = index
                report(sorted(active.values()))
                if not active:
                    break
                finished, _ = wait(active, return_when=FIRST_COMPLETED)
                for future in finished:
                    index = active.pop(future)
                    try:
                        future.result()
                    except Exception as error:
                        errors[index] = error
                        if not self._drawing_stopped(job_id):
                            self.append_log(job_id, f"第 {index + 1} 镜制作失败：{error}")
        self._check_cancel(job_id)
        if not self._drawing_stopped(job_id) and errors:
            index = min(errors)
            error = errors[index]
            failure = ValueError(f"第 {index + 1} 镜制作失败：{error}")
            failure.diagnostic = getattr(error, "diagnostic", "")
            raise failure from error

    def _produce_shot_batch(self, job_id, timeline, planned, narration, key_index, draw, audit):
        """Publish saved previews and prioritize revisions on the same worker pool."""
        folder = self.folder(job_id)
        (folder / "shot-previews").mkdir(exist_ok=True)
        shots = timeline["scenes"]
        live = timeline.get("productionMode") == "live_host"
        replica = bool(timeline.get("referenceRender"))
        visual_field = "replicaVisuals" if replica else "cinema"
        sample = key_sample_timeline(timeline, key_index)
        first = key_index - sample.get("sampleSceneOffset", 0)
        auto_key = self.read(job_id).get("produceAll") and not (folder / "key-sample.json").exists()
        approved_indices = () if auto_key else range(first, first + len(sample["scenes"]))
        audit_lock = RLock()

        def save_preview(index, scene):
            candidate = {**timeline, "scenes": [scene]}
            stop = planned[index + 1]["offset"] if index + 1 < len(planned) else None
            return self._save_shot_preview(folder, index, scene, key_sample_timeline(candidate, 0),
                                           narration_slice(narration, scene["offset"], stop))

        def report(job, batch):
            items = batch["shots"].values()
            saved = sum(bool(item.get("preview")) for item in items)
            job.update(shotBatch=batch, savedShots={"count": saved, "total": len(shots)},
                       progress=92 if batch.get("audit") else round(saved / len(shots) * 90),
                       progressText=("正在检查全片画面与字幕" if batch.get("audit")
                                     else f"已保存 {saved}/{len(shots)} 镜"))
            self.save(job)

        with self.lock:
            job = self.read(job_id)
            batch = job.get("shotBatch") or {
                "id": uuid4().hex, "concurrency": (job.get("shotConcurrency") or self.shot_concurrency()) if replica else 1,
                "keyIndex": key_index, "shots": {str(i): {} for i in range(len(shots))},
            }
            batch.pop("audit", None)
            for index, scene in enumerate(shots):
                item = batch["shots"][str(index)]
                item.pop("active", None)
                if item.get("preview"):
                    record = self._shot_record(job_id, index, item["preview"])
                    if record:
                        shots[index] = record["scene"]
                        # Recheck stale shadow warnings in the full audit without
                        # shrinking or regenerating the saved artwork on resume.
                        issues = (item.get("request") or {}).get("layoutProblems")
                        if item.get("autoRepair") and issues and all(
                                issue["problem"] == "文字重叠" and is_text_shadow(
                                    shots[index].get("replicaVisuals"), issue.get("beat"), issue.get("parts", []))
                                for issue in issues):
                            item.pop("request")
                            item.pop("autoRepair")
                        continue
                    item.pop("preview")
                if scene.get(visual_field) or scene["shotType"] == "evidence":
                    item["preview"] = save_preview(index, scene)
            report(job, batch)
            workers = min(batch["concurrency"], MAX_SHOT_CONCURRENCY)

        def produce(index, request, cause):
            with usage.track("镜头制作", shot=index + 1, cause=cause), usage.scope(shot=index + 1):
                return produce_shot(index, request)

        def produce_shot(index, request):
            original = shots[index]
            if not request:
                candidate = dict(original)
                draw(index, candidate=candidate, checkpoint=True)
                return candidate, save_preview(index, candidate)
            edits = request.get("edits", {})
            candidate = {**original, **edits}
            if original.get("direction") and "visualAction" in edits:
                candidate["direction"] = {**original["direction"], "action": edits["visualAction"]}
            if "title" in edits and edits["title"] != original["title"]:
                candidate["labels"] = [edits["title"][:13]]

            def inspect():
                # Layout checks use the job's shared browser process and report.
                with audit_lock:
                    if self._drawing_stopped(job_id):
                        raise InterruptedError("drawing stopped")
                    audit(key_sample_timeline({**timeline, "scenes": [candidate]}, 0))

            if request.get("layoutProblems") and _fit_replica_labels(candidate, request["layoutProblems"], inspect):
                self.append_log(job_id, f"第 {index + 1} 镜已调整文字大小，单镜复查通过。")
                return candidate, save_preview(index, candidate)
            if candidate["shotType"] == "mechanism":
                draw(index, request["feedback"], original.get(visual_field),
                     repair_beats=request.get("repairBeats"), candidate=candidate)
            try:
                inspect()
            except ValueError as error:
                if not candidate.get("replicaVisuals") or not _fit_replica_labels(
                        candidate, getattr(error, "layout_problems", []), inspect):
                    raise
            return candidate, save_preview(index, candidate)

        def pending(batch):
            items = batch["shots"].items()
            return sorted(
                (int(i) for i, item in items if not item.get("active") and not item.get("error")
                 and (item.get("request") or not item.get("preview"))),
                key=lambda i: (not batch["shots"][str(i)].get("request"), i))

        active = {}
        with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="shot") as pool:
            while True:
                with self.lock:
                    job = self.read(job_id)
                    batch = job["shotBatch"]
                    if not self._drawing_stopped(job_id):
                        for index in pending(batch)[:workers - len(active)]:
                            item = batch["shots"][str(index)]
                            request = item.get("request")
                            item["active"] = "repairing" if request else "generating"
                            cause = item.pop("usageCause", None) or ("auto" if request and "repairBeats" in request else None)
                            active[usage.submit(pool, produce, index, request, cause)] = (index, request)
                    if not active:
                        if self._drawing_stopped(job_id):
                            self._check_cancel(job_id)
                            self._pause_boundary(job_id)
                            return
                        failures = [(i, item["error"]) for i, item in batch["shots"].items() if item.get("error")]
                        if failures:
                            index, error = failures[0]
                            self._finish(job_id, "failed", error=f"第 {int(index) + 1} 镜制作失败：{error}")
                            return
                        if batch.get("keyPending"):
                            self._sync_live_previews(job, timeline)
                            report(job, batch)
                            self._end_review(job_id, version=job["version"] + 1)
                            return
                        batch["audit"] = True
                    report(job, batch)

                if active:
                    finished, _ = wait(active, return_when=FIRST_COMPLETED)
                    with self.lock:
                        job = self.read(job_id)
                        batch = job["shotBatch"]
                        for future in finished:
                            index, request = active.pop(future)
                            item = batch["shots"][str(index)]
                            item.pop("active", None)
                            try:
                                scene, token = future.result()
                            except Exception as error:
                                if not self._drawing_stopped(job_id):
                                    item["error"] = str(error) if isinstance(error, ValueError) else "制作中断，请重试本镜。"
                                    self.append_log(job_id, f"第 {index + 1} 镜制作失败：{error}\n{getattr(error, 'diagnostic', '')}")
                            else:
                                shots[index] = scene
                                item["preview"] = token
                                if request and request.get("edits"):
                                    item["edits"] = {**item.get("edits", {}), **request["edits"]}
                                if request and "repairBeats" not in request:
                                    item.pop("autoRepair", None)
                                item.pop("request", None)
                                if request and index == key_index and not live and "repairBeats" not in request:
                                    batch["keyPending"] = True
                        report(job, batch)
                    continue

                audit_error = None
                try:
                    audit(timeline)
                except ValueError as error:
                    audit_error = error
                with self.lock:
                    self._check_cancel(job_id)
                    if self._pause_boundary(job_id):
                        return
                    job = self.read(job_id)
                    batch = job["shotBatch"]
                    batch.pop("audit", None)
                    report(job, batch)
                    if pending(batch):
                        continue
                    if audit_error:
                        grouped = {}
                        for issue in getattr(audit_error, "layout_problems", []):
                            index = issue["scene"] - 1
                            if 0 <= index < len(shots):
                                grouped.setdefault(index, []).append(issue)
                        for index, issues in grouped.items():
                            item = batch["shots"][str(index)]
                            shot = shots[index]
                            if index in approved_indices or shot["shotType"] != "mechanism" or item.get("autoRepair"):
                                item["error"] = "画面检查未通过，请调整本镜。"
                                continue
                            item["autoRepair"] = True
                            item["request"] = {
                                "feedback": "修正实际画面问题：" + json.dumps(issues[:8], ensure_ascii=False),
                                "layoutProblems": issues if replica else [],
                                "repairBeats": sorted({sum(beat["frame"] <= issue["frame"] for beat in shot["beats"][1:])
                                                       for issue in issues}),
                            }
                        report(job, batch)
                        if pending(batch):
                            continue
                        self.append_log(job_id, f"全片检查失败：{audit_error}\n{getattr(audit_error, 'diagnostic', '')}")
                        self._finish(job_id, "failed", error=str(audit_error))
                        return
                    sample = self._read_optional(job_id, "key-sample.json")
                    updated_sample = key_sample_timeline(timeline, key_index)
                    if auto_key and not sample:
                        self.write_artifact(folder, "key-sample.json", {"sceneIndex": key_index, "timeline": updated_sample})
                    elif live and sample and {**updated_sample, "hostLayoutIssues": []} == {**sample["timeline"], "hostLayoutIssues": []}:
                        if updated_sample != sample["timeline"]:
                            self.write_artifact(folder, "key-sample.json", {**sample, "timeline": updated_sample})
                    elif not sample or sample["timeline"] != updated_sample:
                        batch["keyPending"] = True
                        report(job, batch)
                        continue
                    self._sync_live_previews(job, timeline)
                    if any(item.get("edits") for item in batch["shots"].values()):
                        revised = [{**plan, **{key: shot[key] for key in SHOT_EDITS if key in shot}, "labels": shot["labels"]}
                                   for plan, shot in zip(planned, shots)]
                        for plan, shot in zip(revised, shots):
                            if shot.get("direction"):
                                plan["direction"] = shot["direction"]
                        self.write_artifact(folder, "storyboard-text.json",
                                            {**self.storyboard_artifact(job_id, revised, host_events=timeline.get("hostEventDrafts")),
                                             "recommended": recommend_sample(revised, timeline.get("hostEvents", []))})
                    self.write_artifact(folder, "timeline.json", direction.apply_review(timeline))
                    for cached in folder.glob("scene-*.png"):
                        cached.unlink(missing_ok=True)
                    stamp = now_ms()
                    self._end_stage(job, stamp)
                    job.update(stage="preview", status="review", storyboardPhase="complete", pendingScene=None, produceAll=False,
                               stageStartedAt=None, progress=None, progressText=None, feedback="", error=None,
                               finishedAt=None, version=job["version"] + 1)
                    self.save(job)
                    self.append_log(job_id, "开始：preview。")
                    return

    def _pause_boundary(self, job_id):
        with self.lock:
            job = self.read(job_id)
            if not job.get("pauseRequested"):
                return False
            stamp = now_ms()
            self._end_stage(job, stamp)
            job.update(status="paused", stageStartedAt=None, pauseRequested=False,
                       cancelRequested=False, progress=None, progressText=None, finishedAt=None)
            self.save(job)
        self.append_log(job_id, f"已暂停，恢复后将从“{job['stage']}”继续。")
        return True

    def _host_gestures(self, job):
        effects = job.get("hostEffects")
        if not effects or not effects["gestures"]:
            return []
        tracking = self._read_optional(job["id"], f"recordings/{job['recordingRevision']}/{effects['id']}.json")
        if not tracking:
            raise ValueError("手势轨迹文件缺失，请返回录制页重新分析。")
        return tracking["gestures"]

    def _edited_voice_transcript(self, job, data, *, draft=False):
        transcript = self._read_optional(job["id"], "voice-transcript.json")
        if not transcript:
            raise Conflict("请先识别口播音频。")
        texts = data.get("transcriptTexts", [segment["text"] for segment in transcript])
        if (not isinstance(texts, list) or len(texts) != len(transcript)
                or any(not isinstance(text, str) or "\0" in text for text in texts)):
            raise ValueError("口播段落与识别结果不匹配，请刷新后重试。")
        corrections = data.get("transcriptWordTexts", {})
        if not isinstance(corrections, dict) or not corrections.keys() <= {str(i) for i in range(len(texts))}:
            raise ValueError("校对结果与口播段落不匹配，请重新核对。")
        confirmed = []
        for index, (segment, text) in enumerate(zip(transcript, texts)):
            text = text.strip()
            if not draft and not normalize(text):
                continue
            words = segment["words"]
            if str(index) in corrections:
                # Script corrections only supply labels. Keep IDs and times from the recording.
                labels = corrections[str(index)]
                if (not isinstance(labels, list) or len(labels) != len(words)
                        or any(not isinstance(label, str) or not normalize(label) for label in labels)
                        or "".join(labels).strip() != text):
                    raise ValueError(f"第 {index + 1} 段校对结果与词项不匹配，请重新核对。")
                words = [{**word, "text": label} for word, label in zip(words, labels)]
            elif not draft and normalize(text) != normalize("".join(word["text"] for word in words)):
                # Keep the recorded time span when a correction changes the recognized words.
                words = [{**words[0], "text": text, "end_time": words[-1]["end_time"]}]
            confirmed.append({"text": text, "words": words})
        if not any(normalize(segment["text"]) for segment in confirmed):
            raise ValueError("请保留至少一段口播文字。")
        return confirmed

    def _approve_voice_transcript(self, job, data):
        folder = self.folder(job["id"])
        confirmed = self._edited_voice_transcript(job, data)
        narration = recording.transcript_text({"segments": confirmed})
        draft = {"title": job["sourceTitle"], "narration": narration}
        article = {**pasted_article(narration), "title": draft["title"]}
        words = [word for segment in confirmed for word in segment["words"]]
        build_timeline(draft, [], words, job["voiceFull"]["duration"])
        revision = job["draftRevision"] + 1
        self.write_artifact(folder, "article.json", article)
        self.write_artifact(folder, "approved.json", draft)
        self.write_artifact(folder, "draft-current.json", draft)
        self.write_artifact(folder, f"draft-{revision}.json", draft)
        self.write_artifact(folder, "words.json", {"words": words})
        self.write_artifact(folder, "voice-transcript.json", confirmed)
        job.update(draft=draft, draftRevision=revision, approvedNarration=narration)

    def _run_uploaded_voice(self, job):
        job_id = job["id"]
        folder = self.folder(job_id)
        source = folder / "voice-upload"
        audio_source = job.get("sourceType") == "audio"

        def stopped():
            current = self.read(job_id)
            return current.get("cancelRequested") or current.get("pauseRequested")

        def process_changed(process):
            self._set_process(job_id, process)

        with tempfile.TemporaryDirectory(dir=folder, prefix="voice-processing-") as path:
            temp = Path(path)
            self.update(job_id, progressText="正在本机降噪、增强人声并平衡音量…")
            with usage.track("本机人声增强"):
                duration = recording.prepare_voice(source, temp, stopped, process_changed)
            self.update(job_id, progressText="正在本机识别口播…" if audio_source else "正在识别口播并对齐字幕…")
            local_python = self.root.parent / "asr-venv" / "bin" / "python"
            with usage.track("本机转写"):
                result = recording.transcribe(temp / "narration.wav", temp, stopped, process_changed,
                                              local_python if local_python.is_file() else None, timeout=None)
                segments = recording.repair_zero_duration_words(recording.asr_segments(result))
            if audio_source:
                transcript = []
                for segment in segments:
                    timed = [word for word in segment["words"] if
                             0 <= word["begin_time"] < min(word["end_time"], duration * 1000)
                             and word["end_time"] <= (duration + .18) * 1000]
                    if timed:
                        transcript.append({"text": "".join(word["text"] for word in timed).strip(),
                                           "words": timed})
                words = [word for segment in transcript for word in segment["words"]]
                if not words:
                    raise ValueError("未识别到口播内容，请检查录音是否有清晰的人声。")
            else:
                words = [word for segment in segments for word in segment["words"]]
                try:
                    if not words:
                        raise ValueError("未识别到口播内容。")
                    build_timeline(self._program_script(job), [], words, duration)
                except ValueError as error:
                    raise ValueError("录音与口播稿未能对齐。请上传与稿件一致的清晰录音，或返回修改口播稿。") from error
            with self.lock:
                if stopped():
                    self._check_cancel(job_id)
                    if self._pause_boundary(job_id):
                        return
                current = self.read(job_id)
                for name in ("narration.wav", "narration-original.wav"):
                    (temp / name).replace(folder / name)
                (folder / "narration-enhanced.wav").unlink(missing_ok=True)
                current["voiceAudioChoice"] = "enhanced"
                self.write_artifact(folder, "words.json", {"words": words})
                metadata = current.pop("voiceUpload")
                if audio_source:
                    self.write_artifact(folder, "voice-transcript.json", transcript)
                    current["sourceTitle"] = Path(metadata["filename"]).stem.strip()[:48] or "口播音频"
                self._end_stage(current, now_ms())
                current.update(status="review", version=current["version"] + 1, stageStartedAt=None,
                               progress=None, progressText=None, voiceState="full_ready")
                current["voiceFull"] = {**metadata, "duration": duration, "version": current["version"]}
                self.save(current)
                source.unlink(missing_ok=True)
        self.append_log(job_id, "口播音频已转写，等待核对。" if audio_source else "口播录音已增强并完成字幕对齐，等待确认。")

    def _run_recording(self, job):
        job_id = job["id"]
        operation = job["recordingOperation"]
        revision = operation["revision"]
        folder = self.folder(job_id) / "recordings" / revision
        prepare = operation["kind"] == "prepare"
        analyzing = operation["kind"] == "analyze"

        def owns(current):
            return (current.get("recordingOperation") or {}).get("id") == operation["id"]

        def stopped():
            current = self.read(job_id)
            return not owns(current) or current.get("cancelRequested") or current.get("pauseRequested")

        def process_changed(process):
            self._set_process(job_id, process)

        label = "预检与本机人声增强" if prepare else "人像分割和手势追踪" if analyzing else "本机词级转写"
        self.append_log(job_id, f"录制 {revision}：{label}。")
        try:
            with tempfile.TemporaryDirectory(dir=folder, prefix="processing-") as path:
                temp = Path(path)
                if prepare:
                    with usage.track("预检与本机人声增强"):
                        result = recording.prepare(folder / f"original{operation['suffix']}", temp, stopped, process_changed)
                elif analyzing:
                    def progress(percent):
                        with self.lock:
                            if not stopped():
                                self.update(job_id, progress=percent, progressText=f"本机抠像与手势追踪 · {percent}%")
                    progress(0)
                    with usage.track("抠像与手势追踪"):
                        result, tracking = host_effects.analyze(folder, temp, self._recording_metadata(job),
                                                            stopped, process_changed, progress)
                else:
                    local_python = self.root.parent / "asr-venv" / "bin" / "python"
                    with usage.track("本机转写"):
                        result = recording.transcribe(folder / "narration.wav", temp, stopped, process_changed,
                                                  local_python if local_python.is_file() else None)
                with self.lock:
                    current = self.read(job_id)
                    if stopped():
                        raise Cancelled
                    if prepare:
                        for name in recording.MEDIA:
                            (temp / name).replace(folder / name)
                        self.write_artifact(folder, "metadata.json", {**result, "filename": operation["filename"]})
                        self._clear_visuals(job_id)
                        current.pop("hostEffects", None)
                        current.update(recordingRevision=revision, recordingPhase="ready_to_transcribe",
                                       transcriptRevision=None, approvedTranscriptRevision=None, storyboardPhase=None)
                        if current.get("sourceType") == "recording":
                            current["sourceTitle"] = Path(operation["filename"]).stem.strip()[:48] or "真人口播"
                    elif analyzing:
                        identity = "portrait-" + operation["id"]
                        previous_effects = current.get("hostEffects", {})
                        self.write_artifact(folder, identity + ".json", tracking)
                        (temp / "portrait.mp4").replace(folder / (identity + ".mp4"))
                        extracted = {
                            **result, "id": identity,
                            "gestures": result["gestureCount"] > 0 and previous_effects.get("gestures", job["stage"] == "recording")}
                        background = (previous_effects.get("background", "transparent")
                                      if result["visibleFrames"] and previous_effects.get("cutout", True) else "original")
                        extracted = host_effects.with_background(
                            extracted, background, previous_effects.get("color", "#22675e"))
                        if current["stage"] == "preview":
                            self._write_host_layout(current, extracted=extracted)
                        else:
                            current["hostEffects"] = extracted
                        current["recordingPhase"] = ("transcript_review" if current.get("transcriptRevision")
                                                     else "ready_to_transcribe")
                    else:
                        raw = f"asr-{operation['id']}.json"
                        self.write_artifact(folder, raw, result)
                        candidate = recording.asr_segments(result)
                        before = [(word["begin_time"], word["end_time"]) for segment in candidate for word in segment["words"]]
                        recording.repair_zero_duration_words(candidate)
                        after = [(word["begin_time"], word["end_time"]) for segment in candidate for word in segment["words"]]
                        result["config"]["timingRepairs"] = sum(a != b for a, b in zip(before, after))
                        duration = self.recording_info(job_id, job=current)["media"]["duration"]
                        segments = recording.validate_segments(candidate, round(duration * 1000)) if candidate else []
                        self._save_transcript(current, {"config": result["config"], "rawFile": raw,
                                                        "rawSegments": result["segments"], "segments": segments})
                        current["recordingPhase"] = "transcript_review"
                    self._end_stage(current, now_ms())
                    current.pop("recordingOperation")
                    if prepare and current.get("autoRecognize"):
                        self._recording_action(current, {"action": "transcribe_recording"})
                        return
                    current.update(status="review", version=current["version"] + 1, stageStartedAt=None,
                                   error=None, progress=None, progressText=None)
                    self.save(current)
                self.append_log(job_id, f"录制 {revision} 已就绪。")
        except Exception as error:
            with self.lock:
                current = self.read(job_id)
                if not owns(current):
                    if prepare and current.get("recordingRevision") != revision:
                        shutil.rmtree(folder, ignore_errors=True)
                    return
                if current.get("pauseRequested"):
                    self._pause_boundary(job_id)
                elif current.get("cancelRequested"):
                    self._finish(job_id, "cancelled", error=None)
                else:
                    self.append_log(job_id, f"录制 {revision} 处理失败：{getattr(error, 'diagnostic', '')}\n{traceback.format_exc()}")
                    self._finish(job_id, "failed", error=str(error) if isinstance(error, ValueError)
                                 else "录制处理失败，可在任务日志查看详情后重试。")

    def run(self, job_id):
        job = self.read(job_id)
        with self.ledger.bind(job_id, job["stage"], phase=usage.phase(job), version=job["version"]):
            return self._run(job_id)

    def _run(self, job_id):
        folder = self.folder(job_id)
        producer = self.production
        draw_pool = None

        def read(name):
            return json.loads((folder / name).read_text(encoding="utf-8"))

        def write(name, data):
            self.write_artifact(folder, name, data)

        @usage.timed("排版检查")
        def audit(timeline):
            commercial = timeline.get("cinemaVersion") == CINEMA_VERSION or timeline.get("explainerCinemaVersion")
            if timeline.get("referenceRender", {}).get("version", 0) >= 2:
                label = "参考片画面、动作与字幕"
            else:
                label = "商业片画面与字幕" if commercial else "逐帧文字排版"
            self.append_log(job_id, f"开始检查{label}。")
            report = producer.audit_layout(timeline, folder,
                                           cancelled=lambda: self._cancelled(job_id) or self.read(job_id).get("pauseRequested", False),
                                           process_changed=lambda process: self._set_process(job_id, process))
            self._check_cancel(job_id)
            checked = report["framesChecked"] if report else timeline["frames"]
            self.append_log(job_id, f"{label}检查通过：{checked} 帧。")
            return report or {}

        def audit_and_repair(timeline, approved, article, style):
            try:
                audit(timeline)
                return timeline
            except ValueError as error:
                problems = getattr(error, "layout_problems", None)
                if not problems:
                    raise
                grouped = {}
                for issue in problems:
                    index = issue.get("scene", 0) - 1
                    if not 0 <= index < len(timeline["scenes"]) or not any(timeline["scenes"][index].get(k) for k in ("layers", "cinema")):
                        raise
                    grouped.setdefault(index, []).append(issue)
                if not grouped:
                    raise
                for index, issues in grouped.items():
                    self._check_cancel(job_id)
                    self.append_log(job_id, f"第 {index + 1} 个分镜段未通过画面检查，正在修正。")
                    details = "；".join(f"{x['seconds']}秒{x['problem']}：{x['text']}" for x in issues[:12])
                    feedback = "修复以下可见问题，保留内容、色板和风格，让主体及其动作清楚入画，文字不能越界或遮挡：" + details
                    prior = timeline["scenes"][index]
                    if index < timeline.get("_approvedScenes", 0):
                        raise
                    if prior.get("cinema"):
                        no_motion = [prior["cinema"][issue["shot"] - 1] for issue in issues
                                     if issue.get("shot") and "几乎不可见" in issue["problem"]]
                        if len(no_motion) == len(issues) and all(cut["move"] == "hold" for cut in no_motion):
                            for cut in no_motion:
                                cut["move"] = "push"
                            continue
                        with usage.scope(shot=index + 1), usage.track("排版修复", cause="auto"):
                            result = producer.commercial_scene(approved, prior, style, art=timeline["art"], previous=prior,
                                                               feedback=feedback, model=model_config(storyboard=True))
                        repaired = {**prior, "cinema": result["cinema"]}
                        scenes = list(timeline["scenes"])
                        scenes[index] = repaired
                        aligned = producer.timeline(approved, scenes, read("words.json"), folder)
                        repaired = aligned["scenes"][index]
                        if index == len(scenes) - 1 and repaired["end"] > prior["end"]:
                            repaired["end"] = prior["end"]
                            repaired["cinema"] = [cut for cut in repaired["cinema"] if cut["start"] < prior["end"]]
                            repaired["cinema"][-1]["end"] = prior["end"]
                        timeline["scenes"][index] = repaired
                    else:
                        with usage.scope(shot=index + 1), usage.track("排版修复", cause="auto"):
                            result = producer.redo_scene(approved, article, prior, feedback, style, model_config(storyboard=True))
                        timeline["scenes"][index] = {**prior, **result}
                audit(timeline)
                return timeline

        def model_config(storyboard=False):
            if not self.model_provider:
                return None
            if storyboard and job.get("storyboardModelId"):
                config = self.storyboard_provider().runtime_config(
                    job["storyboardModelId"], job.get("storyboardReasoningEffort", "high"),
                    job.get("storyboardModelBaseUrl"), job.get("storyboardModelApi"))
                if job.get("fastStoryboard"):
                    config["fastStoryboard"] = True
                return config
            return self.script_provider().runtime_config(job.get("modelId"), job.get("reasoningEffort", "high"),
                                                      job.get("modelBaseUrl"), job.get("modelApi"))

        def advance(stage, **changes):
            stamp = now_ms()
            with self.lock:
                job = self.read(job_id)
                self._end_stage(job, stamp)
                job.update(stage=stage, progress=None, progressText=None, stageStartedAt=stamp, **changes)
                self.save(job)
                usage.running_context(self.ledger, job)
            self.append_log(job_id, f"开始：{stage}。")

        try:
            with self.lock:
                job = self.read(job_id)
                if job["status"] != "queued":
                    return
                if self.model_provider and job["stage"] == "script" and not job.get("modelId"):
                    model = self.script_provider().resolve_choice(None, job.get("reasoningEffort", "high"))
                    job.update(modelId=model["id"], reasoningEffort=model["effort"],
                               modelBaseUrl=model["baseUrl"], modelApi=model["api"])
                if (job["stage"] == "storyboard" and not job.get("storyboardModelId")
                        and not job.get("modelId") and not job.get("recordingOperation")):
                    self._choose_storyboard_model(job)
                if job.get("pauseRequested"):
                    job.update(status="paused", stageStartedAt=None, pauseRequested=False, finishedAt=None)
                    self.save(job)
                    self.append_log(job_id, "任务已暂停，可从当前步骤继续。")
                    return
                if self.cancel_events.get(job_id) and self.cancel_events[job_id].is_set():
                    stamp = now_ms()
                    job.update(status="cancelled", finishedAt=stamp, stageStartedAt=None, cancelRequested=False)
                    self.save(job)
                    self.append_log(job_id, "排队中的任务已取消。")
                    return
                stamp = now_ms()
                job.update(status="running", startedAt=job.get("startedAt", stamp), stageStartedAt=stamp,
                           cancelRequested=False)
                self.save(job)
            usage.running_context(self.ledger, job)
            self.append_log(job_id, f"开始：{job['stage']}。")
            stage = job["stage"]
            scenario = get_scenario(job.get("scenario"), job.get("sourceType"))
            editing_host = stage == "preview" or (stage == "storyboard" and job.get("storyboardPhase") == "text_review")
            if stage == "recording" or (editing_host and job.get("recordingOperation", {}).get("kind") == "analyze"):
                self._run_recording(job)
                return
            if stage == "article":
                article = read("source-text.json") if job.get("sourceType") == "text" else producer.article(job["url"])
                self._check_cancel(job_id)
                write("article.json", article)
                with self.lock:
                    current = self.read(job_id)
                    self._end_stage(current, now_ms())
                    base_prompt = self._script_prompt(job, scenario)
                    current.update(sourceTitle=article["title"], status="review", version=current["version"] + 1,
                                   defaultScriptPrompt=base_prompt, stageStartedAt=None,
                                   progress=None, cancelRequested=False, pauseRequested=False)
                    self.save(current)
                self.append_log(job_id, "文章读取完成，等待确认口播提示词。")
                return
            if stage == "script":
                script_args = (read("article.json"), job.get("draft"), job.get("feedback", ""), model_config())
                if job.get("scriptPrompt") is not None:
                    draft = producer.script(*script_args, prompt=DEFAULT_SCRIPT_PROMPT if job["scriptPrompt"] == LEGACY_SCRIPT_PROMPT else job["scriptPrompt"])
                else:
                    draft = producer.script(*script_args)
                self._check_cancel(job_id)
                if job.get("draft") and draft["narration"] == job["draft"]["narration"]:
                    raise ValueError("新稿和当前稿件相同，请补充改稿方向后再试。")
                revision = int(job.get("draftRevision", 0)) + 1
                write(f"draft-{revision}.json", draft)
                write("draft-current.json", draft)
                with self.lock:
                    current = self.read(job_id)
                    stamp = now_ms()
                    self._end_stage(current, stamp)
                    current.update(draft=draft, draftRevision=revision, status="review",
                                   version=current["version"] + 1, feedback="", stageStartedAt=None,
                                   progress=None, cancelRequested=False, pauseRequested=False)
                    self.save(current)
                self.append_log(job_id, "口播稿已生成，等待审核。")
                return
            if stage == "voice":
                if job.get("productionMode") == UPLOADED_VOICE:
                    self._run_uploaded_voice(job)
                    return
                approved = self._program_script(job)
                config = job.get("voiceConfig") or {"model": "cosyvoice-v3-flash", "voice": "longanzhi_v3", "seconds": 5}
                previewing = job.get("voiceState") == "previewing"
                # Generate a short opening excerpt and cap the WAV at the selected duration.
                text = approved["narration"][:(config["seconds"] * 6 + 15)] if previewing else approved["narration"]
                audio, words = producer.voice(text, config["model"], config["voice"])
                self._check_cancel(job_id)
                if previewing:
                    with wave.open(io.BytesIO(audio), "rb") as source:
                        params = source.getparams()
                        frames = source.readframes(min(source.getnframes(), source.getframerate() * config["seconds"]))
                    result = io.BytesIO()
                    with wave.open(result, "wb") as output:
                        output.setparams(params)
                        output.writeframes(frames)
                    (folder / "voice-preview.wav").write_bytes(result.getvalue())
                else:
                    partial = folder / "narration.tmp"
                    partial.write_bytes(audio)
                    partial.replace(folder / "narration.wav")
                    write("words.json", words)
                with self.lock:
                    current = self.read(job_id)
                    self._end_stage(current, now_ms())
                    current.update(status="review", version=current["version"] + 1, stageStartedAt=None,
                                   progress=None, cancelRequested=False, pauseRequested=False,
                                   voiceState="preview_ready" if previewing else "full_ready")
                    current["voicePreview" if previewing else "voiceFull"] = {**config, "version": current["version"]}
                    if not previewing:
                        current["voicePrevious"] = False
                    self.save(current)
                self.append_log(job_id, "试听已生成，等待确认。" if previewing else "完整配音已生成，等待确认。")
                return
            if stage == "storyboard":
                approved = self._program_script(job)
                article = read("article.json")
                phase = job.get("storyboardPhase")

                if scenario:
                    ref_data = self._read_optional(job_id, "reference-style.json")
                    live = scenario == LIVE_HOST
                    portrait = (1080, 1920) if live else None
                    # Upgrade the old paper preset on explicit regeneration only.
                    # Keep already approved samples reproducible during export.
                    if (phase == "text_generating" and not job.get("matchStyle")
                            and (ref_data or {}).get("presetId") == "lemo-vintage"
                            and ref_data != video_preset_snapshot("lemo-vintage")):
                        ref_data = video_preset_snapshot("lemo-vintage")
                        write("reference-style.json", ref_data)
                        job = self.update(job_id, referenceProfile=_style_summary(ref_data))
                    # Older live boards may reach their first sample without a style snapshot.
                    unstyled = (not (ref_data or job.get("referenceProfile"))
                                and scenario.id in (LIVE_HOST.id, REFERENCE_REPLICA.id))
                    if phase in ("text_generating", "sample_generating") and (job.get("matchStyle") or unstyled):
                        self.update(job_id, progressText="AI 正在根据文案设计画面与动作…")
                        ref_data = producer.design_style(
                            approved, "live_host" if live else "ai_voice", job.get("feedback", ""), model_config(storyboard=True))
                        self._check_cancel(job_id)
                        compile_reference(ref_data, portrait=portrait)
                        summary = _style_summary(ref_data)
                        write("reference-style.json", ref_data)
                        job = self.update(job_id, referenceProfile=summary, matchStyle=False, progressText=None)
                        self.append_log(job_id, f"AI 原创画风「{summary['name']}」：{summary['reason']}")
                    if phase == "text_generating" and job.get("fastStoryboard") and ref_data:
                        upgraded = directed_style(ref_data)
                        if upgraded is not ref_data:
                            ref_data = upgraded
                            write("reference-style.json", ref_data)
                    # A new plan can migrate old footage. Never reinterpret approved playback.
                    if phase == "text_generating" and (ref_data or {}).get("referenceId") and not direction.is_v3(ref_data):
                        self.append_log(job_id, "正在为本次分镜补充分析参考片的画风、构图与动作。")

                        def measured(percent, message):
                            self._check_cancel(job_id)
                            self.update(job_id, progressText="正在分析参考片", referenceDetail=message)

                        ref_data = upgrade_reference(self.root.parent, ref_data, measured)
                        self._check_cancel(job_id)
                        write("reference-style.json", ref_data)
                        job = self.update(job_id, referenceProfile=_style_summary(ref_data), progressText=None,
                                          referenceDetail=None)
                    if phase in ("text_generating", "sample_generating"):
                        upgraded = upgrade_comic_profile(ref_data)
                        if upgraded != ref_data:
                            ref_data = upgraded
                            write("reference-style.json", ref_data)
                            self.append_log(job_id, "已根据参考片拆解启用网点漫画分格绘制。")
                    replica = compile_reference(ref_data, portrait=portrait) if (
                        ref_data or job.get("referenceProfile") or scenario.id == REFERENCE_REPLICA.id) else None
                    directed = direction.is_v3(ref_data)
                    frames = []
                    if replica and ref_data.get("analysisMode") == "multimodal":
                        frames = reference_images(self.root.parent, ref_data, model_config(storyboard=True), self.model_provider)
                        self.append_log(job_id, f"全片共用 {len(frames)} 张风格样帧。" if frames else
                                        "参考关键帧不可用或模型与拆解配置不同，本次仅使用文字拆解。")
                    extra_ref = {}
                    if replica and phase in ("text_generating", "scene_redo"):
                        voice_path = (folder / "recordings" / job["recordingRevision"] if live else folder) / "narration.wav"
                        with wave.open(str(voice_path), "rb") as voice:
                            duration = voice.getnframes() / voice.getframerate()
                        extra_ref = {"reference": ref_data, "duration": round(duration, 2)}
                        if directed:
                            extra_ref["words"] = ([word for segment in self.transcript(job_id, job=job, approved=True)["segments"]
                                                   for word in segment["words"]] if live else
                                                  (self._read_optional(job_id, "words.json") or {}).get("words", []))
                        if frames:
                            extra_ref["style_frames"] = frames
                    if live and phase in ("text_generating", "scene_redo") and job.get("hostEffects", {}).get("gestures"):
                        extra_ref["gesture_cues"] = host_effects.director_cues(
                            self._host_gestures(job), self.transcript(job_id, job=job, approved=True),
                            self._recording_metadata(job))
                    previous = self._read_optional(job_id, "storyboard-text.json") or {}
                    scenes = previous.get("scenes")
                    if phase == "text_generating":
                        if scenario == LIVE_HOST and _has_fullscreen_host(previous):
                            scenes = None
                        if getattr(getattr(producer, "scenario_storyboard", None), "__func__", None) is Production.scenario_storyboard:
                            def report_chapters(done, total):
                                if done < total:
                                    text = f"正在为第 {done + 1} 段口播设计分镜，共 {total} 段" if total > 1 else "正在根据口播设计分镜"
                                    self.update(job_id, progress=round((done / total) * 90) if done else None,
                                                progressText=text)
                                    if total > 1:
                                        self.append_log(job_id, text + "。")
                                else:
                                    self.update(job_id, progress=95, progressText="正在整理全片分镜…")

                            extra_ref["cache_folder"] = folder
                            if job.get("requestedShotInterval") is not None:
                                extra_ref["requested_interval"] = job["requestedShotInterval"]
                            extra_ref["should_stop"] = lambda: self._drawing_stopped(job_id)
                            extra_ref["on_progress"] = report_chapters
                        scenes = producer.scenario_storyboard(
                            scenario, approved, article, self.evidence(job_id), scenes,
                            job.get("feedback", ""), model_config(storyboard=True),
                            **extra_ref)
                        self._check_cancel(job_id)
                        if live:
                            plan = self._explainer_timeline(job, scenes)
                            if (not _has_fullscreen_host(previous) and previous.get("scenes") and
                                    any(e.get("locked") or e.get("placement") for e in previous.get("hostEvents", []))):
                                prior_plan = self._explainer_timeline(job, previous["scenes"], previous["hostEvents"], prior=True)
                                retained = remap_host_beats(prior_plan, plan, self.transcript(job_id, job=job, approved=True))
                                plan = self._explainer_timeline(job, scenes, retained)
                            artifact = {"scenes": scenes, "hostEvents": plan["hostEventDrafts"],
                                        "timing": [{"anchor": shot["anchor"], "start": shot["start"] / plan["fps"],
                                                    "end": shot["end"] / plan["fps"]} for shot in plan["scenes"]],
                                        "recommended": recommend_sample(plan["scenes"], plan["hostEvents"])}
                        else:
                            artifact = {**self.storyboard_artifact(job_id, scenes), "recommended": recommend_sample(scenes)}
                        write("storyboard-text.json", artifact)
                        self.update(job_id, storyboardPhase="text_review", feedback="")
                        self._end_review(job_id)
                        return

                    sample = self._read_optional(job_id, "key-sample.json")
                    if phase == "scene_redo":
                        index = job["pendingScene"]
                        redo_record = self._read_optional(job_id, "redo-storyboard.json") if replica else None
                        revision = job.get("shotRevision")
                        if revision and redo_record and redo_record["revision"] == revision:
                            scenes = redo_record["scenes"]
                        else:
                            scenes = producer.scenario_storyboard(
                                scenario, approved, article, self.evidence(job_id), scenes,
                                job.get("feedback", ""), model_config(storyboard=True), target=index,
                                **extra_ref)
                            if replica and revision:
                                write("redo-storyboard.json", {"revision": revision, "scenes": scenes})
                    host_events = previous.get("hostEvents")
                    if live and phase == "scene_redo" and host_events is not None:
                        prior_plan = self._explainer_timeline(job, previous["scenes"], host_events)
                        generated = self._explainer_timeline(job, scenes)
                        host_events = remap_host_beats(prior_plan, generated,
                                                      self.transcript(job_id, job=job, approved=True), job["pendingScene"])
                    timeline = self._explainer_timeline(job, scenes, host_events, ready=True)
                    if directed:
                        drawing_model = model_config(storyboard=True)
                        prompt_revision = hashlib.sha256(Path(direction.__file__).read_bytes() +
                                                       Path(quick_motion.__file__).read_bytes() +
                                                       Path(__file__).with_name("production.py").read_bytes()).hexdigest()
                        asset_hashes = {}
                        for k, asset in timeline["assets"].items():
                            with (folder / "evidence" / asset["file"]).open("rb") as source:
                                asset_hashes[k] = hashlib.file_digest(source, "sha256").hexdigest()

                        style_guide = direction.style_guide(ref_data)
                        frame_hashes = [hashlib.sha256(f["data"].encode()).hexdigest() for f in frames]
                    parallel = phase == "visual_generating" and job.get("produceAll") and not sample
                    if phase == "sample_generating" or parallel:
                        index = job["sampleScene"]
                    elif phase in ("scene_redo", "visual_generating") and sample:
                        index = sample["sceneIndex"]
                    else:
                        raise ValueError("请先生成并审核关键镜头。")

                    # Freeze the input plan for checkpoint keys, even if the final
                    # layout is refined later using measurements from Chromium.
                    planned_clearances = timeline.get("hostClearances", [])
                    if replica and getattr(type(producer), "replica_scene", None) is Production.replica_scene:
                        limit = (job.get("shotBatch") or {}).get("concurrency") if phase == "visual_generating" else None
                        limit = limit or (job.get("shotConcurrency") if phase == "visual_generating" else None) or self.shot_concurrency()
                        draw_pool = ThreadPoolExecutor(max_workers=limit, thread_name_prefix="beat")
                        (folder / "beat-checkpoints").mkdir(exist_ok=True)

                    def checkpoint_name(i):
                        revised = ((phase == "sample_generating" and i == index) or
                                   (phase == "scene_redo" and i == job["pendingScene"]))
                        shot = timeline["scenes"][i]
                        if live:
                            shot = {**shot, "hostClearances": planned_clearances[i]}
                        if directed:
                            stop = scenes[i+1]["offset"] if i+1 < len(scenes) else None
                            scope = {"model": drawing_model, "render": replica, "neighbors": direction.neighbors(scenes, i),
                                     "styleGuide": style_guide, "samples": frame_hashes,
                                     "assets": {k: asset_hashes[k] for k in shot["direction"]["assetIds"]},
                                     "prompt": prompt_revision}
                            return checkpoint_path(i, shot, narration_slice(approved["narration"], shot["offset"], stop),
                                                   scope, job.get("shotRevision") if revised else None)
                        return checkpoint_path(i, shot, approved["narration"], ref_data,
                                               job.get("shotRevision") if revised else None)

                    def direct(i, feedback="", previous_shots=None, repair_beats=None, candidate=None, checkpoint=False):
                        repair = feedback and candidate is None and job.get("pendingScene") != i
                        with usage.scope(shot=i + 1), usage.track("画面修正" if repair else "画面生成", cause="auto" if repair else None):
                            try:
                                return draw_scene(i, feedback, previous_shots, repair_beats, candidate, checkpoint)
                            except ModelTimeout as error:
                                raise ValueError(f"第 {i + 1} 镜画面生成超时。{error}") from error

                    def draw_scene(i, feedback, previous_shots, repair_beats, candidate, checkpoint):
                        scene = timeline["scenes"][i] if candidate is None else candidate
                        if scene["shotType"] != "mechanism":
                            return
                        self._check_cancel(job_id)
                        stop = scenes[i + 1]["offset"] if i + 1 < len(scenes) else None
                        spoken = narration_slice(approved["narration"], scene["offset"], stop)
                        if replica:
                            self.append_log(job_id, f"正在制作第 {i + 1} 镜的二维画面和动作。")
                            live_options = {"portrait": portrait, "host_clearances": planned_clearances[i]} if live else {}
                            if directed:
                                live_options.update(style_frames=frames, assets=direction.scene_assets([scene], timeline["assets"]),
                                                    neighbors=direction.neighbors(scenes, i))
                            elif frames:
                                live_options["style_frames"] = frames
                            if draw_pool is not None:
                                live_options.update(draw_pool=draw_pool)
                                # Explicit visual edits must generate fresh artwork.
                                if previous_shots is None and not feedback:
                                    live_options.update(cache_folder=folder / "beat-checkpoints", revision=checkpoint_name(i))
                            visuals = producer.replica_scene(scene, ref_data, spoken=spoken,
                                                             feedback=feedback, previous=previous_shots,
                                                             repair_beats=repair_beats,
                                                             model=model_config(storyboard=True),
                                                             should_stop=lambda: self._drawing_stopped(job_id), **live_options)
                            if candidate is None or checkpoint:
                                write(checkpoint_name(i), {"visuals": visuals})
                            scene["replicaVisuals"] = visuals
                            if candidate is None or checkpoint:
                                self.append_log(job_id, f"第 {i + 1} 镜画面已保存。")
                            return
                        if phase == "sample_generating":
                            self.update(job_id, progressText=f"正在为关键镜头试看制作第 {i + 1} 镜的 3D 画面")
                        self.append_log(job_id, f"正在设计第 {i + 1} 镜的 3D 道具、机位和主动作。")
                        design = {**scene, "spoken": spoken,
                                  "duration": round((scene["end"] - scene["start"]) / timeline["fps"], 2)}
                        if live:
                            design["hostClearances"] = planned_clearances[i]
                        shots = producer.explainer_cinema(
                            design, [{"title": item["title"], "visualAction": item.get("visualAction", ""),
                                      "camera": item.get("camera", ""),
                                      "beats": [{"label": b["label"], "value": b.get("value")}
                                                for b in item["beats"]]} for item in scenes],
                            previous={"own": previous_shots,
                                      "nearby": timeline["scenes"][i - 1].get("cinema") if i else None},
                            following=next((s["cinema"] for s in timeline["scenes"][i + 1:] if s.get("cinema")), None),
                            feedback=feedback, model=model_config(storyboard=True),
                            should_stop=lambda: self._drawing_stopped(job_id),
                            cache_folder=folder / "shot-checkpoints" if candidate is None or checkpoint else None,
                            revision=job.get("shotRevision"))
                        self._check_cancel(job_id)
                        mount_cinema(scene, shots)
                        if candidate is None or checkpoint:
                            self.append_log(job_id, f"第 {i + 1} 镜 3D 画面已校验并保存。")

                    def check_visuals(sample_index=None, locked_index=None):
                        candidate = timeline if sample_index is None else key_sample_timeline(timeline, sample_index)
                        locked_scenes = set()
                        if locked_index is not None:
                            preview = sample["timeline"]
                            first = locked_index - preview.get("sampleSceneOffset", 0)
                            locked_scenes.update(range(first, first + len(preview["scenes"])))
                        try:
                            report = audit(candidate)
                        except ValueError as error:
                            fixes = {}
                            for issue in getattr(error, "layout_problems", []):
                                i = issue["scene"] - 1
                                if sample_index is not None:
                                    i += sample_index - candidate.get("sampleSceneOffset", 0)
                                if (i in locked_scenes or not 0 <= i < len(scenes)
                                        or timeline["scenes"][i]["shotType"] != "mechanism"):
                                    raise
                                if replica:
                                    shot = candidate["scenes"][issue["scene"] - 1]
                                    point = sum(beat["frame"] <= issue["frame"] for beat in shot["beats"][1:])
                                    issue = {**issue, "beat": point + 1}
                                fixes.setdefault(i, []).append(issue)
                            if not fixes:
                                raise
                            def repair(i):
                                issues = fixes[i]
                                feedback = "修正实际画面的以下问题，保持准确的叙事：" + json.dumps(issues[:8], ensure_ascii=False)
                                beats = {issue["beat"] - 1 for issue in issues} if replica else None
                                direct(i, feedback, timeline["scenes"][i][visual_field], repair_beats=beats)

                            if replica:
                                def report_repairs(active):
                                    if active:
                                        numbers = "、".join(str(i + 1) for i in active)
                                        self.update(job_id, progressText=f"正在修正第 {numbers} 镜的画面检查问题")

                                self._draw_remaining(job_id, fixes, repair, report_repairs)
                                if self._drawing_stopped(job_id):
                                    raise InterruptedError("drawing stopped")
                                self.update(job_id, progressText="正在复查修正后的画面")
                            else:
                                for i in fixes:
                                    repair(i)
                            report = audit(timeline if sample_index is None else key_sample_timeline(timeline, sample_index))
                        finish_host_layout(report, sample_index, locked_index)

                    def finish_host_layout(report, sample_index=None, locked_index=None):
                        if not live or not report.get("hostMeasurements"):
                            return
                        # Measurements use programme frames even for a sliced sample.
                        # Preserve the approved sample exactly during full production.
                        timeline["hostMeasurements"] = report["hostMeasurements"]
                        fixed = {e["id"] for e in sample["timeline"]["hostEvents"]} if locked_index is not None else set()
                        before = timeline["hostEvents"]
                        timeline["hostClearances"] = review_layout(timeline, fixed=fixed)
                        if before != timeline["hostEvents"]:
                            self.append_log(job_id, "已根据实际动画重新编排真人位置，正在复查转场。")
                            revised = timeline if sample_index is None else key_sample_timeline(timeline, sample_index)
                            report = audit(revised)
                            if report.get("hostMeasurements"):
                                timeline["hostMeasurements"] = report["hostMeasurements"]
                                review_layout(timeline, fixed=[e["id"] for e in timeline["hostEvents"]])
                        if timeline["hostLayoutIssues"]:
                            self.append_log(job_id, "真人构图仍有遮挡提示，可在审片时跳转查看。")

                    def check_replica_sample(i):
                        scene = timeline["scenes"][i]
                        original = scene.get(visual_field)

                        def inspect_sample():
                            return audit(key_sample_timeline(timeline, i))

                        try:
                            try:
                                inspect_sample()
                            except ValueError as error:
                                issues = getattr(error, "layout_problems", [])
                                if not issues or scene["shotType"] != "mechanism":
                                    raise
                                if not _fit_replica_labels(scene, issues, inspect_sample):
                                    sample_scene = key_sample_timeline(timeline, i)["scenes"][0]
                                    beats = {sum(beat["frame"] <= issue["frame"] for beat in sample_scene["beats"][1:])
                                             for issue in issues}
                                    feedback = ("修正版画主体的可见性、动作和字幕避让，按以下问题重画：" if replica["family"] == collage.FAMILY
                                                else "修正画面检查问题。缩减重复文字，给每行预留足够行距，动画中也不能重叠：")
                                    with usage.scope(shot=i + 1), usage.track("关键镜排版修复", cause="auto"):
                                        direct(i, feedback + json.dumps(issues[:8], ensure_ascii=False), scene[visual_field],
                                               repair_beats=beats, candidate=scene)
                                    try:
                                        inspect_sample()
                                    except ValueError as recheck:
                                        if not _fit_replica_labels(scene, getattr(recheck, "layout_problems", []), inspect_sample):
                                            raise
                        except Exception as error:
                            if original is not None:
                                scene[visual_field] = original
                            issues = getattr(error, "layout_problems", [])
                            if not issues:
                                raise
                            first = issues[0]
                            seconds = (scene["start"] + first["frame"]) / timeline["fps"]
                            failure = ValueError(f"参考片画面检查未通过：第 {i + 1} 镜，全片 {seconds:.3f} 秒，"
                                                 f"{first['problem']}（{first['text']}）。请调整该镜后重试。")
                            failure.diagnostic = getattr(error, "diagnostic", "")
                            raise failure from error
                        if scene.get(visual_field) is not original:
                            write(checkpoint_name(i), {"visuals": scene[visual_field]})

                    if replica:
                        apply_layouts(timeline, replica)
                    else:
                        timeline.update(explainerCinemaVersion=EXPLAINER_CINEMA_VERSION, art=EXPLAINER_ART)
                    visual_field = "replicaVisuals" if replica else "cinema"
                    prior = self._read_optional(job_id, "timeline.json") or {}
                    prior_scenes = prior.get("scenes", [])
                    current_sample = sample and self._visuals_current(job, sample["timeline"])
                    if (replica and prior.get("referenceRender") == replica
                            and (not live or phase == "scene_redo" or prior.get("hostEvents") == timeline["hostEvents"])):
                        for shot, old in zip(timeline["scenes"], prior_scenes):
                            if old.get(visual_field) and {k: v for k, v in old.items() if k != visual_field} == shot:
                                shot[visual_field] = old[visual_field]
                    if replica:
                        (folder / "shot-checkpoints").mkdir(exist_ok=True)
                        for i, shot in enumerate(timeline["scenes"]):
                            if shot["shotType"] != "mechanism":
                                continue
                            force = ((phase == "sample_generating" and i == index) or
                                     (phase == "scene_redo" and i == job["pendingScene"]))
                            if force:
                                shot.pop(visual_field, None)
                            try:
                                record = self._read_optional(job_id, checkpoint_name(i))
                                if record:
                                    validation = shot
                                    if replica["family"] == collage.FAMILY:
                                        stop = scenes[i + 1]["offset"] if i + 1 < len(scenes) else None
                                        spoken = narration_slice(approved["narration"], shot["offset"], stop)
                                        validation = {"beats": [dict(b) for b in shot["beats"]]}
                                        collage.actor_beats(validation["beats"], spoken)
                                    shot[visual_field] = validate_visuals(record, validation,
                                            family=shot_render(replica, shot)["family"], assets=timeline["assets"])
                            except (ValueError, TypeError) as error:
                                self.append_log(job_id, f"第 {i + 1} 镜的保存记录无效，将重新制作：{error}")
                    renew_sample = not current_sample
                    if phase == "scene_redo":
                        redo = job["pendingScene"]
                        renew_sample = renew_sample or redo == index
                        if directed and current_sample:
                            start = index - sample["timeline"].get("sampleSceneOffset", 0)
                            renew_sample = renew_sample or start <= redo < start + len(sample["timeline"]["scenes"])
                        if live and current_sample:
                            approved_preview = sample["timeline"]
                            revised_preview = key_sample_timeline(timeline, index)
                            first = index - approved_preview["sampleSceneOffset"]

                            def preview_context(project):
                                return (project["previewStartFrame"], project["frames"], project["sampleSceneOffset"],
                                        [(e["id"], e["frame"], e["cue"], e.get("beatRef"),
                                          e.get("autoLayout", e)["endFrame"]) for e in project["hostEvents"]])

                            renew_sample = (first <= redo < first + len(approved_preview["scenes"])
                                            or preview_context(revised_preview) != preview_context(approved_preview))
                        for i, shot in enumerate(timeline["scenes"]):
                            if not replica and i != redo and i < len(prior_scenes) and prior_scenes[i].get("cinema"):
                                mount_cinema(shot, prior_scenes[i]["cinema"])
                        self.update(job_id, progress=30, progressText=f"正在重做第 {redo + 1} 镜")
                        if not replica or not timeline["scenes"][redo].get(visual_field):
                            direct(redo, job.get("feedback", ""),
                                   prior_scenes[redo].get(visual_field) if redo < len(prior_scenes) else None)
                    if phase == "sample_generating" or (phase == "scene_redo" and renew_sample):
                        if not (phase == "scene_redo" and index == redo) and (
                                not replica or not timeline["scenes"][index].get(visual_field)):
                            self.update(job_id, progress=25, progressText=f"正在设计关键镜头（第 {index + 1} 镜）")
                        candidate = key_sample_timeline(timeline, index)
                        first = index - candidate.get("sampleSceneOffset", 0)
                        targets = [i for i in range(first, first + len(candidate["scenes"]))
                                   if not timeline["scenes"][i].get(visual_field) and (phase != "scene_redo" or i != redo)]
                        if replica and len(targets) > 1:
                            self._draw_remaining(job_id, targets, direct, lambda _: None)
                        else:
                            for i in targets:
                                direct(i)
                        if replica and self._pause_boundary(job_id):
                            return
                        self.update(job_id, progress=75, progressText=f"正在检查关键镜头画面（第 {index + 1} 镜）")
                        if replica and not live and (not directed or len(candidate["scenes"]) == 1):
                            check_replica_sample(index)
                        else:
                            check_visuals(sample_index=index)
                        if phase == "scene_redo":
                            write("storyboard-text.json", {**self.storyboard_artifact(job_id, scenes, host_events=host_events),
                                                           "recommended": recommend_sample(scenes)})
                        sample = {"sceneIndex": index, "timeline": key_sample_timeline(timeline, index)}
                        write("key-sample.json", sample)
                        if phase != "sample_generating" or not job.get("produceAll"):
                            self.update(job_id, storyboardPhase="sample_review", pendingScene=None, feedback="")
                            self._end_review(job_id)
                            return
                        # The same checked key shot seeds both the manual and automatic paths.
                        phase = "visual_generating"
                        current_sample = True
                        job = self.update(job_id, storyboardPhase=phase, produceAll=False, progress=0,
                                          progressText="正在制作全片动画", shotConcurrency=self.shot_concurrency())
                        if self._pause_boundary(job_id):
                            return
                    if (not job.get("shotBatch") or live) and not parallel:
                        if not current_sample:
                            raise ValueError("请按参考片重新生成关键镜头试看。")
                        sample_project = sample["timeline"]
                        first = index - sample_project.get("sampleSceneOffset", 0)
                        for i, sample_scene in enumerate(sample_project["scenes"], first):
                            sample_visual = sample_scene.get(visual_field)
                            if sample_visual:
                                if replica:
                                    timeline["scenes"][i][visual_field] = sample_visual
                                else:
                                    mount_cinema(timeline["scenes"][i], sample_visual)
                        if live:
                            # Recover the measured placement and issue list from the
                            # approved preview before checking its reproducibility.
                            approved_events = {event["id"]: event for event in sample_project["hostEvents"]}
                            for pos, event in enumerate(timeline["hostEvents"]):
                                saved = approved_events.get(event["id"])
                                if saved and saved["frame"] == event["frame"] and saved["cue"] == event["cue"]:
                                    timeline["hostEvents"][pos] = saved
                            start = sample_project["previewStartFrame"]
                            end = start + sample_project["frames"]
                            timeline["hostLayoutIssues"] = [
                                issue for issue in timeline["hostLayoutIssues"] if not start <= issue["frame"] < end
                            ] + sample_project["hostLayoutIssues"]
                        if not job.get("shotBatch") and sample["timeline"] != key_sample_timeline(timeline, index):
                            raise ValueError("关键镜头已发生变化，请重新生成试看。")
                    if not replica and phase == "visual_generating" and prior.get("explainerCinemaVersion") == EXPLAINER_CINEMA_VERSION:
                        for i, (shot, old) in enumerate(zip(timeline["scenes"], prior_scenes)):
                            if not shot.get("cinema") and old.get("cinema") and {k: v for k, v in old.items() if k != "cinema"} == shot:
                                mount_cinema(shot, old["cinema"])
                    if (replica or live) and phase == "visual_generating":
                        def audit_batch(candidate):
                            report = audit(candidate)
                            if candidate is timeline:
                                finish_host_layout(report, locked_index=index)

                        self._produce_shot_batch(job_id, timeline, scenes, approved["narration"], index, direct, audit_batch)
                        return
                    pending_targets = [i for i, shot in enumerate(timeline["scenes"])
                                       if i != index and not shot.get(visual_field) and shot["shotType"] == "mechanism"]
                    total_scenes = len(timeline["scenes"])
                    if replica:
                        self._draw_remaining(job_id, pending_targets, direct, lambda _active: None)
                        if self._pause_boundary(job_id):
                            return
                    else:
                        for step_idx, i in enumerate(pending_targets):
                            pct = max(5, round((step_idx / (len(pending_targets) + 1)) * 90))
                            self.update(job_id, progress=pct,
                                        progressText=f"正在制作第 {i + 1}/{total_scenes} 镜（{step_idx + 1}/{len(pending_targets)}）")
                            direct(i)
                            pct_done = round(((step_idx + 1) / (len(pending_targets) + 1)) * 90)
                            self.update(job_id, progress=pct_done,
                                        progressText=f"已完成第 {i + 1}/{total_scenes} 镜（{step_idx + 1}/{len(pending_targets)}）")
                    self.update(job_id, progress=92, progressText="正在检查全片画面与字幕")
                    check_visuals(locked_index=index)
                    if replica and self._pause_boundary(job_id):
                        return
                    if phase == "scene_redo":
                        write("storyboard-text.json", {**self.storyboard_artifact(job_id, scenes, host_events=host_events),
                                                       "recommended": recommend_sample(scenes)})
                    if live:
                        # The issue list can change after checking all frames of a
                        # passage that began in the preview. Keep its slice in sync.
                        updated_sample = key_sample_timeline(timeline, index)
                        if updated_sample != sample["timeline"]:
                            if {**updated_sample, "hostLayoutIssues": []} != {**sample["timeline"], "hostLayoutIssues": []}:
                                raise ValueError("自动构图改变了已确认的关键镜头，请重新试看。")
                            write("key-sample.json", {"sceneIndex": index, "timeline": updated_sample})
                    write("timeline.json", direction.apply_review(timeline))
                    for cached in folder.glob("scene-*.png"):
                        cached.unlink(missing_ok=True)
                    advance("preview", pendingScene=None, feedback="", storyboardPhase="complete")
                    self._end_review(job_id)
                    return

                def directed_scenes(scenes, timing):
                    result = []
                    for index, scene in enumerate(scenes):
                        stop = scenes[index + 1]["offset"] if index + 1 < len(scenes) else None
                        spoken = narration_slice(approved["narration"], scene["offset"], stop)
                        shot = timing["scenes"][index]
                        result.append({**scene, "spoken": spoken, "duration": (shot["end"] - shot["start"]) / timing["fps"]})
                    return result

                def direct_scenes(planned, initial=None, feedback_index=None):
                    art = initial["art"] if initial else None
                    rendered = [{**planned[0], "cinema": initial["cinema"]}] if initial else []
                    for i in range(len(rendered), len(planned)):
                        self._check_cancel(job_id)
                        self.append_log(job_id, f"正在制作第 {i + 1}/{len(planned)} 个分镜段。")
                        scene = planned[i]
                        result = producer.commercial_scene(
                            approved, scene, style, art=art, previous=rendered[-1] if rendered else None,
                            feedback=job.get("feedback", "") if feedback_index == i else "",
                            model=model_config(storyboard=True))
                        art = result["art"]
                        rendered.append({**scene, "cinema": result["cinema"]})
                    return {"art": art, "scenes": rendered}

                def commercial_timeline(scenes, art):
                    timeline = producer.timeline(approved, scenes, read("words.json"), folder)
                    timeline.update(art=art, cinemaVersion=CINEMA_VERSION)
                    return timeline

                def save_timeline(timeline, style):
                    audit_and_repair(timeline, approved, article, style)
                    timeline.pop("_approvedScenes", None)
                    self._check_cancel(job_id)
                    write("storyboard.json", {key: timeline[key] for key in ("scenes", "palette", "art", "cinemaVersion") if key in timeline})
                    write("timeline.json", timeline)
                    for cached in folder.glob("scene-*.png"):
                        cached.unlink(missing_ok=True)
                    advance("preview", pendingScene=None, feedback="", storyboardPhase="complete")
                    self.append_log(job_id, "全片时间线已就绪，等待实时预览审核。")
                    self._end_review(job_id)

                if phase == "text_generating":
                    previous = self._read_optional(job_id, "storyboard-text.json")
                    scenes = producer.storyboard(approved, article, previous, job.get("feedback", ""), model_config(storyboard=True))
                    self._check_cancel(job_id)
                    write("storyboard-text.json", self.storyboard_artifact(job_id, scenes))
                    self.update(job_id, storyboardPhase="text_review", feedback="")
                    self._end_review(job_id)
                    return
                if phase == "sample_generating":
                    style = read("style.json")
                    scenes = read("storyboard-text.json")["scenes"]
                    timeline = producer.timeline(approved, scenes, read("words.json"), folder)
                    first = directed_scenes(scenes, timeline)[0] if hasattr(producer, "commercial_scene") else scenes[0]
                    design = producer.style_sample(approved, first, style, model_config(storyboard=True))
                    self._check_cancel(job_id)
                    if "cinema" in design:
                        timeline = commercial_timeline([{**first, "cinema": design["cinema"]}, *scenes[1:]], design["art"])
                    else:
                        timeline["palette"] = design["palette"]
                        timeline["scenes"][0]["layers"] = design["layers"]
                    sample_timeline = {**timeline, "frames": timeline["scenes"][0]["end"], "scenes": timeline["scenes"][:1]}
                    audit_and_repair(sample_timeline, approved, article, style)
                    if "layers" in design:
                        design["layers"] = sample_timeline["scenes"][0]["layers"]
                        timeline["scenes"][0]["layers"] = design["layers"]
                        write("style-sample.json", {"timeline": timeline, "design": design})
                    else:
                        design["cinema"] = sample_timeline["scenes"][0]["cinema"]
                        write("style-sample.json", {"timeline": sample_timeline, "design": design,
                                                    "storyboard": scenes})
                    self.update(job_id, storyboardPhase="sample_review")
                    self._end_review(job_id)
                    return
                if phase == "visual_generating":
                    style = read("style.json")
                    scenes = read("storyboard-text.json")["scenes"]
                    sample_record = read("style-sample.json")
                    sample = sample_record["design"]
                    if sample_record.get("storyboard", scenes) != scenes:
                        raise ValueError("分镜文字已更新，请重新生成第一段试看。")
                    if "cinema" in sample:
                        timing = producer.timeline(approved, scenes, read("words.json"), folder)
                        planned = directed_scenes(scenes, timing)
                        design = direct_scenes(planned, initial=sample)
                        timeline = commercial_timeline(design["scenes"], design["art"])
                        timeline["_approvedScenes"] = 1
                    else:
                        rendered = [{**scenes[0], "layers": sample["layers"]}]
                        for scene in scenes[1:]:
                            result = producer.redo_scene(approved, article, {**scene, "layers": sample["layers"]}, "按照本镜文字分镜重新设计画面", style, model_config(storyboard=True))
                            self._check_cancel(job_id)
                            rendered.append({**scene, "layers": result["layers"]})
                        timeline = producer.timeline(approved, rendered, read("words.json"), folder)
                        timeline["palette"] = sample["palette"]
                    save_timeline(timeline, style)
                    return
                style = self._read_optional(job_id, "style.json") or resolve_style(None)
                timeline_file = folder / "timeline.json"
                if job.get("pendingScene") is not None and timeline_file.is_file():
                    timeline = read("timeline.json")
                    index = job["pendingScene"]
                    prior = timeline["scenes"][index]
                    if timeline.get("cinemaVersion") == CINEMA_VERSION:
                        replacement = producer.commercial_scene(approved, prior, style, art=timeline["art"],
                                                                 previous=prior, feedback=job.get("feedback", ""),
                                                                 model=model_config(storyboard=True))
                        scenes = list(timeline["scenes"])
                        scenes[index] = {**prior, "cinema": replacement["cinema"]}
                        timeline = commercial_timeline(scenes, timeline["art"])
                    elif hasattr(producer, "commercial_scene"):
                        planned = directed_scenes(timeline["scenes"], timeline)
                        design = direct_scenes(planned, feedback_index=index)
                        timeline = commercial_timeline(design["scenes"], design["art"])
                    else:
                        replacement = producer.redo_scene(approved, article, prior, job.get("feedback", ""), style,
                                                          model_config(storyboard=True))
                        timeline["scenes"][index] = {**prior, **replacement}
                    self._check_cancel(job_id)
                else:
                    prior = self._read_optional(job_id, "storyboard.json")
                    design = None
                    text_scenes = self._read_optional(job_id, "storyboard-text.json")
                    if hasattr(producer, "commercial_scene") and text_scenes and not job.get("feedback"):
                        scenes = validate_storyboard(text_scenes, approved["narration"])
                        timing = producer.timeline(approved, scenes, read("words.json"), folder)
                        design = direct_scenes(directed_scenes(scenes, timing))
                        scenes = design["scenes"]
                    elif hasattr(producer, "commercial_scene") or job.get("visualStyle"):
                        design = producer.direct_storyboard(approved, article, style, prior,
                                                            job.get("feedback", ""), model_config(storyboard=True))
                        scenes = design["scenes"]
                    else:
                        scenes = producer.storyboard(approved, article, prior,
                                                     job.get("feedback", ""), model_config(storyboard=True))
                    self._check_cancel(job_id)
                    if design and "art" in design:
                        timeline = commercial_timeline(scenes, design["art"])
                    else:
                        timeline = producer.timeline(approved, scenes, read("words.json"), folder)
                        if design:
                            timeline["palette"] = design["palette"]
                save_timeline(timeline, style)
                return
            if stage == "preview":
                self._end_review(job_id)
                return
            if stage == "final":
                last = -1

                def progress(value):
                    nonlocal last
                    if value > last:
                        last = value
                        self.update(job_id, progress=value)

                final_timeline = read("timeline.json")
                if (direction.apply_review(final_timeline).get("styleReview") or {}).get("status") == "blocked":
                    raise ValueError("参考片有未解决的素材缺口，请返回分镜修正。")
                if scenario:
                    sample = read("key-sample.json")
                    if (not self._visuals_current(job, final_timeline)
                            or final_timeline.get("scenario") != job["scenario"] or
                            key_sample_timeline(final_timeline, sample["sceneIndex"]) != sample["timeline"]):
                        raise ValueError("关键镜头与全片预览不一致，请重新审核。")
                elif hasattr(producer, "commercial_scene") and final_timeline.get("cinemaVersion") != CINEMA_VERSION:
                    advance("preview")
                    self._end_review(job_id)
                    return
                audit(final_timeline)
                producer.render(final_timeline, folder, "final", progress,
                                cancelled=lambda: self._cancelled(job_id) or self.read(job_id).get("pauseRequested", False),
                                process_changed=lambda process: self._set_process(job_id, process))
                if self._pause_boundary(job_id):
                    return
                self._check_cancel(job_id)
                self._finish(job_id, "completed", progress=100, usageDuration=final_timeline.get("frames", 0) / (final_timeline.get("fps") or 30))
        except Cancelled:
            self._finish(job_id, "cancelled", error=None)
        except Exception as error:
            if self.read(job_id).get("pauseRequested") and not self._cancelled(job_id):
                self._finish(job_id, "paused", error=None, progress=None)
                return
            if self._cancelled(job_id):
                self._finish(job_id, "cancelled", error=None)
                return
            if isinstance(error, (ValueError, ModelTimeout)):
                message = str(error)
            else:
                message = "这一步没能完成，可查看任务日志中的详细错误后重试。"
            diagnostic = getattr(error, "diagnostic", "")
            stderr = getattr(error, "stderr", "")
            if isinstance(stderr, bytes):
                stderr = stderr.decode("utf-8", errors="replace")
            details = "\n".join(str(part) for part in (diagnostic, stderr, traceback.format_exc()) if part)
            failed_stage = self.read(job_id).get("stage", "unknown")
            self.append_log(job_id, f"步骤失败（{failed_stage}）：{message}\n{details}")
            self._finish(job_id, "failed", error=message)
        finally:
            if draw_pool is not None:
                draw_pool.shutdown(wait=True, cancel_futures=True)

    def _set_process(self, job_id, process):
        if process is None:
            self.running_processes.pop(job_id, None)
        else:
            self.running_processes[job_id] = process
            if self._cancelled(job_id) and process.poll() is None:
                process.terminate()

    def _end_review(self, job_id, **changes):
        with self.lock:
            job = self.read(job_id)
            stamp = now_ms()
            self._end_stage(job, stamp)
            job.update(status="review", stageStartedAt=None, progress=None, progressText=None, cancelRequested=False,
                       error=None, finishedAt=None, **changes)
            self.save(job)

    def _finish(self, job_id, status, **changes):
        with self.lock:
            job = self.read(job_id)
            stamp = now_ms()
            self._end_stage(job, stamp)
            job.pop("referenceDetail", None)
            job.update(status=status, stageStartedAt=None, finishedAt=stamp, cancelRequested=False,
                       pauseRequested=False, progressText=None, **changes)
            self.save(job)
        self.append_log(job_id, f"任务状态：{status}。")
