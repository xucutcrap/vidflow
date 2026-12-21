"""Filesystem persistence for local jobs. Workflow decisions stay in Jobs."""
import json
import logging
from pathlib import Path
from tempfile import NamedTemporaryFile

from .contracts import can_resume


# Shared by history, notifications and the stage bar while detail is loading.
SUMMARY_FIELDS = (
    "id", "version", "status", "stage", "createdAt", "stageStartedAt", "sourceTitle", "sourceType", "url",
    "productionMode", "storyboardPhase", "recordingPhase", "voiceState", "progress", "progressText",
    "pauseRequested", "cancelRequested", "savedShots", "error",
)


def job_summary(job):
    summary = {key: job[key] for key in SUMMARY_FIELDS if key in job}
    for key, fields in (("draft", ("title",)), ("referenceProfile", ("id", "name", "tagline", "kind")), ("scenario", ("id",))):
        value = job.get(key)
        if isinstance(value, dict):
            summary[key] = {field: value[field] for field in fields if field in value}
    if can_resume(job):
        summary["canResume"] = True
    return summary


class JobStore:
    def __init__(self, root):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)

    def folder(self, job_id):
        if not isinstance(job_id, str) or len(job_id) != 32 or any(c not in "0123456789abcdef" for c in job_id):
            raise FileNotFoundError
        return self.root / job_id

    def read(self, job_id):
        job = json.loads((self.folder(job_id) / "state.json").read_text(encoding="utf-8"))
        if not isinstance(job, dict) or job.get("id") != job_id:
            raise ValueError("任务状态与目录不一致")
        if job.get("stage") == "sample":
            job["stage"] = "preview"
        return job

    def read_optional(self, job_id, name):
        try:
            return json.loads((self.folder(job_id) / name).read_text(encoding="utf-8"))
        except FileNotFoundError:
            return None

    def save(self, job):
        self.write_artifact(self.folder(job["id"]), "state.json", job)
        return job

    @staticmethod
    def write_artifact(folder, name, data):
        target = folder / name
        # Concurrent workers must never share a partial file.
        stream = NamedTemporaryFile("w", dir=target.parent, suffix=".tmp", delete=False, encoding="utf-8")
        partial = Path(stream.name)
        try:
            with stream:
                json.dump(data, stream, ensure_ascii=False)
            partial.replace(target)
        finally:
            partial.unlink(missing_ok=True)

    def iter_jobs(self, *, recovering=False):
        for path in self.root.glob("*/state.json"):
            try:
                job = self.read(path.parent.name)
                if recovering and not job.get("status"):
                    raise ValueError("缺少任务状态")
            except (OSError, ValueError) as error:
                if recovering:
                    logging.getLogger(__name__).warning("跳过无法恢复的任务 %s (%s)", path.parent.name, error)
                continue
            yield job

    def list(self, *, summary=False):
        jobs = []
        durations = {}
        for job in self.iter_jobs():
            job.pop("shotBatch", None)
            jobs.append(job_summary(job) if summary else job)
            for stage, seconds in job.get("stageDurations", {}).items():
                if isinstance(seconds, (int, float)) and seconds > 0:
                    durations.setdefault(stage, []).append(seconds)
        jobs.sort(key=lambda job: job.get("createdAt", 0), reverse=True)
        averages = {stage: round(sum(values) / len(values)) for stage, values in durations.items() if values}
        return {"jobs": jobs, "stageAverages": averages}
