const REQUEST_BYTES = 4 * 1024 * 1024;
const BUFFER_BYTES = 24 * 1024 * 1024;
const TIMESLICE_MS = 1000;

export async function sendTutorialChunk(path, offset, data) {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(`${path}/chunks?offset=${offset}`, {
      method: 'POST',
      headers: {'Content-Type': 'application/octet-stream'},
      body: data,
      signal: AbortSignal.timeout(25000),
    }).catch(error => {
      if (attempt) throw error;
      return null;
    });
    if (!response) continue;
    const payload = await response.json();
    if (!response.ok || payload.bytes !== offset + data.size) {
      throw new Error(payload.error || '本机未确认收到录制片段。');
    }
    return;
  }
}

export class TutorialCapture {
  constructor(recorder, {write, onStopped, onMode, now = () => performance.now(), maxBytes = BUFFER_BYTES}) {
    this.recorder = recorder;
    this.write = write;
    this.onStopped = onStopped;
    this.onMode = onMode;
    this.now = now;
    this.maxBytes = maxBytes;
    this.mode = 'idle';
    this.modeSince = now();
    this.recordedMs = 0;
    this.skippedMs = 0;
    this.bytes = 0;
    this.buffered = 0;
    this.queue = Promise.resolve();
    this.chapters = [];
    this.finished = new Promise(resolve => {
      recorder.addEventListener('stop', () => {
        this.setMode('stopped');
        resolve();
        onStopped();
      }, {once: true});
    });
    recorder.addEventListener('error', event => {
      this.error ||= event.error || new Error('浏览器录制中断。');
      this.stop();
    });
    recorder.addEventListener('dataavailable', event => this.enqueue(event.data));
  }

  start(mode) {
    this.recorder.start(TIMESLICE_MS);
    this.setMode('recording');
    this.setMode(mode);
  }

  setMode(mode) {
    if (mode === this.mode || this.mode === 'stopped' || (this.mode === 'stopping' && mode !== 'stopped')) return;
    const now = this.now();
    if (mode === 'recording' && this.recorder.state === 'paused') this.recorder.resume();
    if (mode !== 'recording' && !['stopped', 'stopping'].includes(mode) && this.recorder.state === 'recording') {
      this.recorder.pause();
      this.recorder.requestData();
    }
    if (this.mode === 'recording') this.recordedMs += now - this.modeSince;
    if (this.mode === 'waiting') this.skippedMs += now - this.modeSince;
    this.modeSince = now;
    this.mode = mode;
    this.onMode(mode);
  }

  mark(label, manual = false) {
    if (this.chapters.length >= 4096) return;
    const at = (this.recordedMs + (this.mode === 'recording' ? this.now() - this.modeSince : 0)) / 1000;
    const last = this.chapters.at(-1);
    if (!manual && last?.at === at) {
      last.label = label;
    } else {
      this.chapters.push({at, label: manual ? `${label} · 标记` : label});
    }
  }

  enqueue(data) {
    if (!data.size || this.error) return;
    if (this.buffered + data.size > this.maxBytes) {
      this.error = new Error('写盘跟不上录制，已结束录制并保留此前收到的画面。');
      this.stop();
      return;
    }
    this.buffered += data.size;
    this.queue = this.queue.then(async () => {
      if (this.writeFailed) return;
      for (let start = 0; start < data.size; start += REQUEST_BYTES) {
        const chunk = data.slice(start, start + REQUEST_BYTES);
        await this.write(this.bytes, chunk);
        this.bytes += chunk.size;
      }
    }).catch(error => {
      this.writeFailed = true;
      this.error ||= error;
      this.stop();
    }).finally(() => {
      this.buffered -= data.size;
    });
  }

  stop() {
    this.setMode('stopping');
    if (this.recorder.state !== 'inactive') this.recorder.stop();
    return this.finished;
  }

  async result() {
    await this.stop();
    await this.queue;
    return {
      skippedSeconds: this.skippedMs / 1000,
      ...(!this.error && {recordedSeconds: this.recordedMs / 1000}),
      chapters: this.chapters,
    };
  }
}
