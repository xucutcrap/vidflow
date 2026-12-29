import React, {useLayoutEffect, useRef, useState} from 'react';
import {Modal} from 'antd';
import {request} from './api';
import {TutorialCapture, sendTutorialChunk} from './tutorial-capture.mjs';
import {Icon} from './ui';

const stages = {source: '查看来源', article: '读取来源', script: '口播稿', voice: '配音', recording: '实录', storyboard: '分镜', preview: '全片审片', final: '导出'};
const views = {project: '新建项目', styles: '制作风格', reference: '参考视频', history: '项目管理', usage: '用量统计'};
const statusLabels = {recording: '录制中', waiting: '正在跳过等待', manual: '手动暂停', privacy: '密钥输入期间暂停', controls: '面板打开，录制暂停'};
const STORAGE_KEY = 'vidflow.tutorial.recovery';
const WAIT_LEAD_MS = 800;
const INTERACTION_MS = 1500;
const controlsSelector = '[data-tutorial-controls], .tutorial-control-modal';
const passwordSelector = 'input[type="password"]';
const base = id => `/api/tutorials/${id}`;
const fileUrl = (id, name) => `${base(id)}/${encodeURIComponent(name)}?download=1`;

function storedRecording() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY));
    return /^[0-9a-f]{32}$/.test(saved?.id) ? saved : null;
  } catch {
    return null;
  }
}

function remember(saved) {
  try {
    if (saved) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // The current session can still finish if browser storage is unavailable.
  }
}

function time(seconds) {
  const value = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(value / 60);
  return minutes ? `${minutes} 分 ${value % 60} 秒` : `${value} 秒`;
}

async function saveFile(id, folder, name) {
  const response = await fetch(fileUrl(id, name));
  if (!response.ok || !response.body) throw new Error(`无法读取 ${name}。`);
  const handle = await folder.getFileHandle(name, {create: true});
  const writer = await handle.createWritable();
  await response.body.pipeTo(writer);
}

function releaseMedia(stream, mic, audioContext) {
  stream?.getTracks().forEach(track => track.stop());
  mic?.getTracks().forEach(track => track.stop());
  audioContext?.close().catch(() => {});
}

export function TutorialRecorder({job, view, step, waitKey, settingsOpen}) {
  const [open, setOpen] = useState(false);
  const [directory, setDirectory] = useState(null);
  const [recordMic, setRecordMic] = useState(false);
  const [session, setSession] = useState(null);
  const [recovery, setRecovery] = useState(storedRecording);
  const [result, setResult] = useState(null);
  const [mode, setMode] = useState('idle');
  const [starting, setStarting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [warning, setWarning] = useState('');
  const currentRef = useRef(null);
  const context = useRef({});
  const label = view === 'project' && job ? (stages[step || job.stage] || '项目制作') : (views[view] || '工作台');
  const chapterKey = [view, job?.id, step || job?.stage].join(':');

  function sync() {
    const current = currentRef.current;
    if (!current || current.finishing) return;
    const screen = context.current;
    const now = performance.now();
    const pending = screen.waitKey || (screen.view === 'reference'
      ? document.querySelector('[data-tutorial-wait]')?.dataset.tutorialWait : '');
    if (current.waitKey !== pending) {
      current.waitKey = pending;
      current.waitSince = current.started ? now : now - WAIT_LEAD_MS;
      current.keepWait = false;
    }
    const dialog = screen.settingsOpen || Array.from(document.querySelectorAll('[role="dialog"]')).some(element =>
      !element.closest(controlsSelector) && !element.querySelector(controlsSelector) && element.getClientRects().length > 0);
    const mediaPlaying = Array.from(document.querySelectorAll('video, audio')).some(media => !media.paused && !media.ended);
    clearTimeout(current.timer);
    const until = Math.max(current.waitSince + WAIT_LEAD_MS, current.keepUntil);
    let next = 'recording';
    if (document.activeElement?.matches(passwordSelector) || current.protectPassword) {
      next = 'privacy';
    } else if (screen.open) {
      next = 'controls';
    } else if (current.paused) {
      next = 'manual';
    } else if (pending && !mediaPlaying && !current.keepWait) {
      if (dialog) current.timer = setTimeout(sync, 350);
      else if (now >= until) next = 'waiting';
      else current.timer = setTimeout(sync, until - now);
    }
    if (!current.started) {
      if (screen.open) return;
      current.capture.mark(screen.label);
      current.chapterKey = screen.chapterKey;
      try {
        current.capture.start(next);
      } catch (err) {
        current.finishing = true;
        current.releaseMedia();
        request(base(current.saved.id), null, null, 'DELETE').catch(() => {});
        currentRef.current = null;
        remember(null);
        delete document.documentElement.dataset.tutorialRecording;
        setError(`无法开始录制：${err.message}`);
        setSession(null);
        setOpen(true);
        return;
      }
      current.started = true;
    } else {
      current.capture.setMode(next);
      if (screen.chapterKey !== current.chapterKey) {
        current.capture.mark(screen.label);
        current.chapterKey = screen.chapterKey;
      }
    }
  }

  useLayoutEffect(() => {
    context.current = {open, view, waitKey, settingsOpen, label, chapterKey};
    sync();
  });

  useLayoutEffect(() => {
    if (!session) return;
    const beforeUnload = event => { event.preventDefault(); event.returnValue = ''; };
    const interact = event => {
      const target = event.target;
      if (!(target instanceof Element) || target.closest(controlsSelector)) return;
      if (event.type === 'pointerdown' && target.closest(passwordSelector)) session.protectPassword = true;
      session.keepUntil = performance.now() + INTERACTION_MS;
      sync();
    };
    const focus = event => {
      session.protectPassword = event.target instanceof Element && event.target.matches(passwordSelector);
      interact(event);
      sync();
    };
    const releasePassword = () => {
      session.protectPassword = false;
      queueMicrotask(sync);
    };
    const actions = ['pointerdown', 'keydown', 'wheel', 'play', 'pause', 'ended'];
    const observer = new MutationObserver(records => {
      if (records.some(record => record.type === 'attributes' ||
        [...record.addedNodes, ...record.removedNodes].some(node => node instanceof Element &&
          (node.matches('[data-tutorial-wait], [role="dialog"]') || node.querySelector('[data-tutorial-wait], [role="dialog"]'))))) {
        sync();
      }
    });
    observer.observe(document.body, {subtree: true, childList: true, attributes: true, attributeFilter: ['data-tutorial-wait']});
    actions.forEach(name => document.addEventListener(name, interact, {capture: true, passive: true}));
    document.addEventListener('focusin', focus, true);
    document.addEventListener('focusout', releasePassword, true);
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      observer.disconnect();
      actions.forEach(name => document.removeEventListener(name, interact, true));
      document.removeEventListener('focusin', focus, true);
      document.removeEventListener('focusout', releasePassword, true);
      window.removeEventListener('beforeunload', beforeUnload);
      clearTimeout(session.timer);
    };
  }, [session]);

  async function chooseDirectory() {
    setError('');
    try { setDirectory(await window.showDirectoryPicker({mode: 'readwrite'})); }
    catch (err) { if (err.name !== 'AbortError') setError(`无法选择文件夹：${err.message}`); }
  }

  async function start() {
    if (!directory || starting || recovery) return;
    setStarting(true);
    setError('');
    setWarning('');
    setResult(null);
    document.documentElement.dataset.tutorialRecording = 'true';
    let stream;
    let mic;
    let audioContext;
    let id;
    const handle = crypto.randomUUID();
    try {
      navigator.mediaDevices.setCaptureHandleConfig({handle, permittedOrigins: [location.origin]});
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: {displaySurface: 'browser', frameRate: {ideal: 30, max: 30}},
        audio: true,
        preferCurrentTab: true,
        surfaceSwitching: 'exclude',
      });
      const track = stream.getVideoTracks()[0];
      if (track?.getSettings().displaySurface !== 'browser' || track.getCaptureHandle?.()?.handle !== handle) {
        throw new Error('请选择当前 VidFlow 标签页。');
      }
      let input = stream;
      if (recordMic) {
        try {
          mic = await navigator.mediaDevices.getUserMedia({audio: true, video: false});
        } catch (err) {
          throw new Error(`无法打开麦克风：${err.message}`);
        }
        if (stream.getAudioTracks().length) {
          audioContext = new AudioContext();
          const mixed = audioContext.createMediaStreamDestination();
          audioContext.createMediaStreamSource(stream).connect(mixed);
          audioContext.createMediaStreamSource(mic).connect(mixed);
          await audioContext.resume();
          input = new MediaStream([track, ...mixed.stream.getAudioTracks()]);
        } else {
          input = new MediaStream([track, ...mic.getAudioTracks()]);
        }
      }
      const mimeType = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm'].find(type => MediaRecorder.isTypeSupported(type));
      if (!mimeType) throw new Error('当前浏览器不支持 WebM 录制，请使用最新版 Chrome。');
      ({id} = await request('/api/tutorials', {}));
      if (track.readyState !== 'live') throw new Error('共享已结束，请重新开始录制。');
      const saved = {id, folderName: `VidFlow教程-${new Date().toISOString().replace(/[:.]/g, '-')}-${id.slice(-4)}`};
      const current = {saved, directory, keepUntil: 0, releaseMedia: () => releaseMedia(stream, mic, audioContext)};
      const recorder = new MediaRecorder(input, {mimeType, videoBitsPerSecond: 5_000_000});
      current.capture = new TutorialCapture(recorder, {
        write: (offset, data) => sendTutorialChunk(base(id), offset, data),
        onStopped: () => finish(current),
        onMode: setMode,
      });
      track.addEventListener('ended', () => finish(current), {once: true});
      track.addEventListener('capturehandlechange', () => {
        if (track.getCaptureHandle?.()?.handle !== handle) finish(current);
      });
      currentRef.current = current;
      remember(saved);
      setSession(current);
      setOpen(false);
    } catch (err) {
      releaseMedia(stream, mic, audioContext);
      if (id) request(base(id), null, null, 'DELETE').catch(() => {});
      delete document.documentElement.dataset.tutorialRecording;
      if (err.name !== 'AbortError') setError(err.message || '无法开始录制。');
    } finally {
      setStarting(false);
    }
  }

  async function exportRecording(saved, destination) {
    setSaving(true);
    setError('');
    try {
      const manifest = await request(`${base(saved.id)}/export`, saved.metadata || {});
      setResult({manifest, saved});
      if (destination) {
        const folder = await destination.getDirectoryHandle(saved.folderName, {create: true});
        await saveFile(saved.id, folder, manifest.file);
        await saveFile(saved.id, folder, '剪辑清单.json');
        setResult({manifest, location: `${destination.name}/${saved.folderName}`});
        await request(base(saved.id), null, null, 'DELETE').catch(() => {});
        remember(null);
        setRecovery(null);
      }
    } catch (err) {
      setError(`导出未完成：${err.message}`);
    } finally {
      setSaving(false);
    }
  }

  async function finish(current = currentRef.current) {
    if (!current || current.finishing) return;
    current.finishing = true;
    clearTimeout(current.timer);
    setSaving(true);
    const stopped = current.started ? current.capture.stop() : Promise.resolve();
    setOpen(true);
    await stopped;
    current.releaseMedia();
    const metadata = current.started ? await current.capture.result() : {};
    setWarning(current.capture.error?.message || '');
    const saved = {...current.saved, metadata};
    remember(saved);
    currentRef.current = null;
    setSession(null);
    setRecovery(saved);
    await exportRecording(saved, current.directory);
    delete document.documentElement.dataset.tutorialRecording;
  }

  async function clearRecovery() {
    if (!recovery) return;
    setSaving(true);
    try {
      await request(base(recovery.id), null, null, 'DELETE');
      remember(null);
      setRecovery(null);
      setResult(null);
      setError('');
      setWarning('');
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  function continueDemo() {
    session.paused = false;
    session.keepWait = true;
    session.keepUntil = performance.now() + INTERACTION_MS;
    setOpen(false);
  }

  const supported = typeof window.showDirectoryPicker === 'function' &&
    !!navigator.mediaDevices?.getDisplayMedia && !!navigator.mediaDevices?.setCaptureHandleConfig &&
    typeof MediaRecorder !== 'undefined';
  const status = saving ? '正在导出' : open && session ? '面板打开，录制暂停' : statusLabels[mode];
  return <div className="tutorial-recorder" data-tutorial-controls>
    <button type="button" className={`wb-nav-item${open ? ' is-active' : ''}`}
      title={session || saving ? `教程录制 · ${status}` : '教程录制'} onClick={() => setOpen(true)}>
      <Icon name="camera" size={17}/><span className="wb-nav-label">教程录制{(session || saving) && ` · ${status}`}</span>
    </button>
    <Modal open={open} centered title="教程录制" width={560} zIndex={1100} className="tutorial-control-modal"
      transitionName="" maskTransitionName="" onCancel={() => setOpen(false)}
      footer={<div className="wb-settings-footer tutorial-actions" data-tutorial-controls>
        {session ? <>
          <button type="button" className="secondary" disabled={saving} onClick={() => {
            session.paused = true;
            setMode('manual');
            setOpen(false);
          }}>手动暂停</button>
          <button type="button" className="secondary" disabled={saving} onClick={() => {
            session.capture.mark(label, true);
            setOpen(false);
          }}>添加章节</button>
          <button type="button" className="secondary" disabled={saving} onClick={continueDemo}>继续演示</button>
          <button type="button" className="primary" disabled={saving} onClick={() => finish()}>结束并导出</button>
        </> : <>
          <button type="button" className="secondary" disabled={!supported || saving || starting}
            onClick={chooseDirectory}>{directory ? '更换文件夹' : '选择文件夹'}</button>
          {recovery ? <>
            <button type="button" className="secondary" disabled={saving} onClick={clearRecovery}>清除本机临时素材</button>
            <button type="button" className="primary" disabled={saving} onClick={() => exportRecording(recovery, directory)}>
              {saving ? '正在导出…' : '重新导出'}</button>
          </> : <button type="button" className="primary" disabled={!supported || !directory || saving || starting}
            onClick={start}>{starting ? '正在准备…' : '开始录制'}</button>}
        </>}
      </div>}>
      <div className="tutorial-panel" data-tutorial-controls>
        {!supported && <p className="tutorial-alert" role="alert">请使用最新版 Chrome，通过本机地址打开工作台。</p>}
        {session || saving ? <div className="tutorial-session" role="status">
          <strong>{status}</strong>
          <small>{session?.saved.folderName || recovery?.folderName}</small>
        </div> : result ? <div className="tutorial-session" role="status">
          <strong>教程已导出 · {time(result.manifest.durationSeconds)}</strong>
          <small>跳过等待 {time(result.manifest.skippedSeconds)} · {result.manifest.chapters.length} 个章节</small>
          {result.location && <small>{result.location}</small>}
          {result.saved && <div className="tutorial-links">
            <a href={fileUrl(result.saved.id, result.manifest.file)}>下载 MP4</a>
            <a href={fileUrl(result.saved.id, '剪辑清单.json')}>下载剪辑清单</a>
          </div>}
        </div> : recovery ? <div className="tutorial-session">
          <strong>有一份录制可恢复</strong>
          <small>{recovery.folderName}</small>
          <a href={fileUrl(recovery.id, '录制素材.webm')}>下载已收到的 WebM</a>
        </div> : <div className="tutorial-session">
          <strong>{directory ? directory.name : '先选择保存文件夹'}</strong>
          <small>开始后共享当前 VidFlow 标签页。需要页面声音时，勾选标签页音频。</small>
          <label className="tutorial-mic">
            <input type="checkbox" checked={recordMic} disabled={!supported || starting}
              onChange={event => setRecordMic(event.target.checked)}/>
            录制麦克风解说
          </label>
        </div>}
        {error && <p className="tutorial-alert" role="alert">{error}</p>}
        {warning && <p className="tutorial-alert" role="alert">{warning}</p>}
        <p className="tutorial-note">任务干等时自动暂停。想在等待画面上继续讲解，可点「继续演示」。</p>
      </div>
    </Modal>
  </div>;
}
