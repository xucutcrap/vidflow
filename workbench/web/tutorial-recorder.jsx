import React, {useEffect, useRef, useState} from 'react';
import {Modal} from 'antd';
import {Icon} from './ui';

const stages = {article: '读取来源', script: '口播稿', voice: '配音', recording: '实录', storyboard: '分镜', preview: '全片审片', final: '导出'};
const views = {project: '新建项目', styles: '风格库', reference: '参考片库', history: '任务历史', usage: '用量与耗时'};

export function TutorialRecorder({job, view, settingsOpen, onCaptureChange}) {
  const [open, setOpen] = useState(false);
  const [directory, setDirectory] = useState(null);
  const [session, setSession] = useState(null);
  const [state, setState] = useState('idle');
  const [manualPause, setManualPause] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState('');
  const [count, setCount] = useState(0);
  const [cut, setCut] = useState(0);
  const [starting, setStarting] = useState(false);
  const sessionRef = useRef(null);
  const working = view === 'project' && ['running', 'queued'].includes(job?.status);
  const label = view === 'project' && job ? (stages[job.stage] || '项目制作') : (views[view] || '工作台');

  useEffect(() => {
    if (!working) { setWaiting(false); return; }
    const timer = setTimeout(() => setWaiting(true), 5000);
    return () => clearTimeout(timer);
  }, [working, job?.id, job?.stage]);

  useEffect(() => {
    if (!session) return;
    const handler = event => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [session]);

  async function chooseDirectory() {
    setError('');
    try { setDirectory(await window.showDirectoryPicker({mode: 'readwrite'})); }
    catch (err) { if (err.name !== 'AbortError') setError(`无法选择文件夹：${err.message}`); }
  }

  async function start() {
    setError('');
    if (!directory || settingsOpen || starting) return;
    setStarting(true);
    let stream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({video: {displaySurface: 'browser'}, audio: true, preferCurrentTab: true});
      if (stream.getVideoTracks()[0]?.getSettings().displaySurface !== 'browser') {
        throw new Error('请选择当前 VidFlow 浏览器标签页，以免录入其他窗口。');
      }
      const mime = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find(type => MediaRecorder.isTypeSupported(type));
      if (!mime) throw new Error('当前浏览器不支持 WebM 录像，请使用最新版 Chrome。');
      const folderName = `VidFlow教程-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      const folder = await directory.getDirectoryHandle(folderName, {create: true});
      if (stream.getVideoTracks()[0].readyState !== 'live') throw new Error('共享已结束，请重新开始录制。');
      const current = {stream, mime, folder, folderName, createdAt: new Date().toISOString(), segments: [], recorder: null, queue: Promise.resolve(), desired: null, closed: false};
      sessionRef.current = current;
      stream.getVideoTracks()[0].addEventListener('ended', () => finish(current));
      setCount(0); setManualPause(false); setSession(current); setState('准备录制');
    } catch (err) {
      stream?.getTracks().forEach(track => track.stop());
      if (err.name !== 'AbortError') setError(err.message || '无法开始录制。');
    } finally {
      setStarting(false);
    }
  }

  async function writeManifest(current) {
    const file = await current.folder.getFileHandle('剪辑清单.json', {create: true});
    const writer = await file.createWritable();
    await writer.write(JSON.stringify({format: 'VidFlow tutorial v1', createdAt: current.createdAt, segments: current.segments}, null, 2));
    await writer.close();
  }

  async function stopSegment(current) {
    const segment = current.recorder;
    if (!segment) return;
    current.recorder = null;
    if (segment.recorder.state !== 'inactive') segment.recorder.stop();
    try {
      const recorderError = await segment.finished;
      await segment.writes;
      if (recorderError || segment.writeError) throw recorderError || segment.writeError;
      await segment.writer.close();
    } catch (err) {
      await segment.writer.abort().catch(() => {});
      throw err;
    }
    const ended = new Date();
    current.segments.push({file: segment.filename, stage: segment.label, startedAt: segment.started.toISOString(), endedAt: ended.toISOString(), durationSeconds: Math.round((ended - segment.started) / 100) / 10});
    await writeManifest(current);
    setCount(current.segments.length);
  }

  async function startSegment(current, target) {
    const number = String(current.segments.length + 1).padStart(3, '0');
    const filename = `${number}-${target.label}.webm`;
    const file = await current.folder.getFileHandle(filename, {create: true});
    const writer = await file.createWritable();
    let recorder;
    try { recorder = new MediaRecorder(current.stream, {mimeType: current.mime}); }
    catch (err) { await writer.abort().catch(() => {}); throw err; }
    const segment = {filename, label: target.label, key: target.key, writer, recorder, started: new Date(), writes: Promise.resolve()};
    segment.finished = new Promise(resolve => {
      recorder.addEventListener('stop', () => resolve(null), {once: true});
      recorder.addEventListener('error', event => resolve(event.error || new Error('录制中断')), {once: true});
    });
    recorder.addEventListener('dataavailable', event => {
      if (event.data.size) segment.writes = segment.writes.then(() => writer.write(event.data)).catch(err => { segment.writeError = err; });
    });
    current.recorder = segment;
    try { recorder.start(1000); }
    catch (err) { current.recorder = null; await writer.abort().catch(() => {}); throw err; }
  }

  function schedule(current) {
    current.queue = current.queue.then(async () => {
      const target = current.desired;
      if (current.recorder && (!target || current.recorder.key !== target.key)) await stopSegment(current);
      if (!current.closed && current.desired && !current.recorder) await startSegment(current, current.desired);
      if (!current.closed) setState(current.recorder ? '录制中' : '已暂停');
      onCaptureChange(!!current.recorder);
    }).catch(err => {
      current.closed = true;
      current.stream.getTracks().forEach(track => track.stop());
      onCaptureChange(false);
      setSession(null); sessionRef.current = null; setState('idle');
      setError(`保存录制失败：${err.message}。已完成的片段仍在 ${current.folderName} 文件夹中；当前片段可能不完整。`);
    });
  }

  useEffect(() => {
    if (!session || session.closed) return;
    session.desired = manualPause || waiting || settingsOpen ? null : {label, key: `${label}:${cut}:${job?.id || ''}`};
    // Treat the capture as active until its stop event has flushed the current segment.
    if (session.desired) onCaptureChange(true);
    schedule(session);
  }, [session, manualPause, waiting, settingsOpen, label, cut, job?.id]);

  function finish(current = sessionRef.current) {
    if (!current || current.closed) return;
    current.closed = true; current.desired = null;
    setState('正在保存');
    current.queue = current.queue.then(async () => {
      await stopSegment(current);
      if (!current.segments.length) await writeManifest(current);
      current.stream.getTracks().forEach(track => track.stop());
      sessionRef.current = null; onCaptureChange(false); setSession(null); setState('idle');
    }).catch(err => {
      current.stream.getTracks().forEach(track => track.stop());
      sessionRef.current = null; onCaptureChange(false); setSession(null); setState('idle');
      setError(`保存录制失败：${err.message}。请检查 ${current.folderName} 文件夹。`);
    });
  }

  const supported = typeof window.showDirectoryPicker === 'function' && !!navigator.mediaDevices?.getDisplayMedia && typeof MediaRecorder !== 'undefined';
  return <div className="tutorial-recorder">
    <button type="button" className={`wb-nav-item${open ? ' is-active' : ''}`}
      title={session ? `教程录制 · ${state}` : '教程录制'} onClick={() => setOpen(true)}>
      <Icon name="camera" size={17}/><span className="wb-nav-label">教程录制{session ? ` · ${state}` : ''}</span>
    </button>
    <Modal open={open} centered title="教程录制" width={560} zIndex={1100} onCancel={() => setOpen(false)}
      footer={<div className="wb-settings-footer tutorial-actions">
        {!session ? <>
          <button type="button" className="secondary" disabled={!supported} onClick={chooseDirectory}>{directory ? '更换文件夹' : '选择文件夹'}</button>
          <button type="button" className="primary" disabled={!supported || !directory || settingsOpen || starting} onClick={start}>{starting ? '正在准备…' : '开始录制'}</button>
        </> : <>
          <button type="button" className="secondary" onClick={() => setManualPause(value => !value)} disabled={state === '正在保存'}>{manualPause ? '继续录制' : '暂停录制'}</button>
          <button type="button" className="secondary" onClick={() => setCut(value => value + 1)} disabled={manualPause || waiting || settingsOpen || state === '正在保存'}>分段标记</button>
          <button type="button" className="primary" onClick={() => finish()} disabled={state === '正在保存'}>结束并保存</button>
        </>}
      </div>}>
      <div className="tutorial-panel">
        <p className="tutorial-description">记录操作，自动跳过生成等待</p>
        {!supported && <p className="tutorial-alert" role="alert">请使用 Chrome，通过本机 localhost 打开工作台。</p>}
        {!session ? <div className="tutorial-steps">
          <div><span className="tutorial-step-number">1</span><p><strong>选择保存位置</strong><small>{directory ? directory.name : '视频片段和剪辑清单将保存在这里'}</small></p></div>
          <div><span className="tutorial-step-number">2</span><p><strong>共享当前标签页</strong><small>需要页面声音时，勾选标签页音频</small></p></div>
        </div> : <div className="tutorial-session" role="status"><strong>{state}{settingsOpen ? ' · 设置页面期间暂停' : manualPause ? ' · 手动暂停' : waiting ? ' · 等待生成' : ''}</strong><small>已保存 {count} 段 · {session.folderName}</small></div>}
        {error && <p className="tutorial-alert" role="alert">{error}</p>}
        <p className="tutorial-note">请保持页面打开，刷新或关闭可能丢失当前片段。共享时请确认选择当前工作台；不录制麦克风。</p>
      </div>
    </Modal>
  </div>;
}
