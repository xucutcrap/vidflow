"""Job-local, silent pictures. Only final approval may publish a muxed movie."""
from collections import deque
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import logging
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from threading import Event, Lock

from . import usage
from .job_store import JobStore

ROOT = Path(__file__).resolve().parent.parent


def digest(path):
    result = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            result.update(chunk)
    return result.hexdigest()


def picture_key(timeline, folder, mode):
    files = [ROOT / 'package-lock.json', ROOT / 'workbench/render.mjs', ROOT / 'workbench/render-assets.mjs',
             ROOT / 'workbench/render-chrome.sh', ROOT / 'workbench/picture-frames.mjs',
             *sorted((ROOT / 'workbench/video').glob('*.*'))]
    files.extend(folder / 'evidence' / item['file'] for item in (timeline.get('assets') or {}).values())
    if timeline.get('productionMode') == 'live_host':
        effects = timeline.get('hostEffects') or {}
        movie = effects['id'] + '.mp4' if effects.get('cutout') else 'host.mp4'
        files.append(folder / 'recordings' / timeline['recordingRevision'] / movie)
    chrome = Path(os.getenv('CHROME_PATH') or '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
    inputs = [mode, timeline, os.getenv('VIDEO_FACTORY_GL'), str(chrome),
              chrome.stat().st_mtime_ns if chrome.is_file() else None,
              [(p.name, digest(p)) for p in files]]
    return hashlib.sha256(json.dumps(inputs, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


class PictureCache:
    def __init__(self):
        self.lock = Lock()
        self.active = None
        self.percent = 0

    def prepare(self, timeline, folder, mode, progress, cancelled, process_changed):
        # A confirmation during pre-render joins the running work. Waiting never
        # holds the job store lock, and cancellation is checked on both paths.
        while not self.lock.acquire(timeout=.25):
            if cancelled():
                raise InterruptedError('cancelled')
            if self.active == folder:
                progress(self.percent)
        try:
            self.percent = 0
            self.active = folder
            if cancelled():
                raise InterruptedError('cancelled')
            key = picture_key(timeline, folder, mode)
            cache = folder / '.picture-cache'
            picture = cache / 'picture.mp4'
            try:
                record = json.loads((cache / 'ready.json').read_text())
                if isinstance(record, dict) and record.get('key') == key and record.get('sha256') == digest(picture):
                    with usage.track("复用已渲染画面"):
                        progress(90)
                    return picture
            except (OSError, ValueError):
                pass
            if cancelled():
                raise InterruptedError('cancelled')
            cache.mkdir(exist_ok=True)
            for stale in cache.glob('render-*'):
                shutil.rmtree(stale, ignore_errors=True)
            with tempfile.TemporaryDirectory(prefix='render-', dir=cache) as tmp:
                target = Path(tmp) / 'picture.mp4'
                # Freeze the timeline while the reviewer can still make edits.
                source = folder / '.picture-input.json'
                JobStore.write_artifact(folder, source.name, timeline)
                try:
                    args = ['node', 'workbench/render.mjs', str(source), str(target), str(timeline['frames']), mode, key]
                    with subprocess.Popen(args, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                          text=True) as process:
                        process_changed(process)
                        diagnostics = deque(maxlen=200)
                        try:
                            for line in process.stdout:
                                if cancelled():
                                    raise InterruptedError('cancelled')
                                if line.startswith('usage '):
                                    usage.render_event(line)
                                elif line.startswith('progress '):
                                    value = round(float(line.split()[1]) * 90)
                                    if value > self.percent:
                                        self.percent = value
                                        progress(value)
                                else:
                                    diagnostics.append(line.rstrip())
                            if process.wait(timeout=30):
                                failure = ValueError('画面导出失败，请确认本机浏览器可用后重试。')
                                failure.diagnostic = '\n'.join(diagnostics)
                                raise failure
                        finally:
                            if process.poll() is None:
                                process.terminate()
                            process_changed(None)
                finally:
                    source.unlink(missing_ok=True)
                if cancelled():
                    raise InterruptedError('cancelled')
                if picture_key(timeline, folder, mode) != key:
                    raise ValueError('渲染期间画面素材或程序发生变化，请重新导出。')
                record = {'key': key, 'sha256': digest(target)}
                target.replace(picture)
                JobStore.write_artifact(cache, 'ready.json', record)
                shutil.rmtree(cache / 'parts', ignore_errors=True)
                return picture
        finally:
            self.active = None
            self.lock.release()


class ReviewRenderer:
    """One local pre-render. Stop when an edit supersedes the current review."""
    def __init__(self, pictures):
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix='review-picture')
        self.pictures = pictures
        self.folder = None
        self.future = None
        self.stop_event = None
        self.process = None
        self.progress = None

    def stop(self):
        if self.stop_event:
            self.stop_event.set()
            process = self.process
            if process and process.poll() is None:
                process.terminate()
            self.future.result()
            self.folder = self.stop_event = self.progress = None

    def start(self, folder, timeline):
        self.stop()
        self.folder = folder
        self.stop_event = Event()
        self.progress = 0

        def changed(process):
            self.process = process
            if process and self.stop_event.is_set():
                process.terminate()

        def report(percent):
            self.progress = min(99, round(percent / .9))

        def prepare():
            try:
                with usage.track("后台预渲染"):
                    self.pictures.prepare(timeline, folder, 'final', report, self.stop_event.is_set, changed)
                self.progress = 100
            except Exception as error:
                self.progress = None
                if not self.stop_event.is_set():
                    logging.getLogger(__name__).warning('后台渲染未完成，确认后会重试 %s: %s', folder.name, error)

        self.future = usage.submit(self.pool, prepare)

    def shutdown(self):
        self.stop()
        self.pool.shutdown()
