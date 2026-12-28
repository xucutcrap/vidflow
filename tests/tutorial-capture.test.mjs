import assert from 'node:assert/strict';
import test from 'node:test';
import {TutorialCapture} from '../workbench/web/tutorial-capture.mjs';

class Recorder extends EventTarget {
  state = 'inactive';
  operations = [];

  start() { this.state = 'recording'; this.operations.push('start'); }
  pause() { this.state = 'paused'; this.operations.push('pause'); }
  resume() { this.state = 'recording'; this.operations.push('resume'); }
  requestData() { this.operations.push('flush'); }
  stop() {
    this.state = 'inactive';
    this.operations.push('stop');
    queueMicrotask(() => this.dispatchEvent(new Event('stop')));
  }
  data(text) {
    this.dispatchEvent(Object.assign(new Event('dataavailable'), {data: new Blob([text])}));
  }
}

test('a one-hour wait excludes the waiting time and chapter marks keep a single recorder', async () => {
  const recorder = new Recorder();
  const written = [];
  let now = 0;
  const capture = new TutorialCapture(recorder, {
    write: async (offset, blob) => written.push([offset, await blob.text()]),
    onStopped: () => {},
    onMode: () => {},
    now: () => now,
  });
  capture.start('recording');
  capture.mark('提交任务');
  now += 4000;
  recorder.data('start');
  capture.setMode('waiting');
  await capture.queue;
  now += 3600_000;
  assert.equal(recorder.state, 'paused');
  assert.deepEqual(written, [[0, 'start']]);
  capture.setMode('recording');
  capture.mark('展示结果');
  now += 3000;
  recorder.data('end');
  assert.deepEqual(await capture.result(), {
    skippedSeconds: 3600,
    recordedSeconds: 7,
    chapters: [{at: 0, label: '提交任务'}, {at: 4, label: '展示结果'}],
  });
  assert.deepEqual(recorder.operations, ['start', 'pause', 'flush', 'resume', 'stop']);
  assert.deepEqual(written, [[0, 'start'], [5, 'end']]);
});

test('a stalled disk write stops before more data exceeds the buffer and drains the valid prefix', async () => {
  const recorder = new Recorder();
  const written = [];
  let unblock;
  const blocked = new Promise(resolve => { unblock = resolve; });
  const capture = new TutorialCapture(recorder, {
    maxBytes: 8,
    write: async (offset, blob) => { await blocked; written.push([offset, await blob.text()]); },
    onStopped: () => {},
    onMode: () => {},
  });
  capture.start('recording');
  recorder.data('one');
  recorder.data('two');
  recorder.data('overflow');
  assert.equal(recorder.state, 'inactive');
  assert.equal(capture.buffered, 6);
  assert.match(capture.error.message, /写盘跟不上/);
  unblock();
  await capture.result();
  assert.deepEqual(written, [[0, 'one'], [3, 'two']]);
  assert.equal(capture.buffered, 0);
});
