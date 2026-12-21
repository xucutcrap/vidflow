import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Select} from 'antd';
import {Player} from '@remotion/player';
import {AbsoluteFill, Audio, OffthreadVideo, useCurrentFrame} from 'remotion';
import {SkeletonLines} from './ui';
import {HostBackground} from './host-background';
import {TranscriptCorrection} from './transcript-correction';
import {GestureOverlay, PortraitVideo, gestureLabels, portraitBackground} from '../video/host-effects';

export function useTranscript(job, enabled) {
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const jobId = job.id;
  const {recordingRevision, transcriptRevision} = job.recording || {};
  useEffect(() => {
    if (!enabled || !transcriptRevision) return undefined;
    const controller = new AbortController();
    fetch(`/api/jobs/${jobId}/transcript`, {signal: controller.signal}).then(async response => {
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || '无法读取口播文字。');
      if (!controller.signal.aborted) {
        setResult(payload);
        setError('');
      }
    }).catch(err => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [enabled, jobId, recordingRevision, transcriptRevision]);
  return {transcript: result?.recordingRevision === recordingRevision &&
      result?.transcriptRevision === transcriptRevision ? result : null, error};
}

export const liveMediaProps = job => ({
  hostUrl: job.recording?.media?.videoUrl,
  narrationUrl: job.recording?.media?.audioUrl || `/api/jobs/${job.id}/narration.wav`,
});

function RecordingFootage({hostUrl, narrationUrl, project, effects, tracking}) {
  const frame = useCurrentFrame();
  const style = {left: 0, top: 0, width: project.width, height: project.height};
  return <AbsoluteFill style={{background: effects?.cutout ?
    portraitBackground(effects, true) : '#171d1c'}}>
    {effects?.cutout ? <PortraitVideo hostUrl={hostUrl} media={project} effects={effects} style={style}/> :
      <OffthreadVideo src={hostUrl} muted style={style}/>}
    {tracking && <GestureOverlay {...tracking} debug frame={frame} mediaStyle={style}
      width={project.width} height={project.height}/>}
    <Audio src={narrationUrl}/>
  </AbsoluteFill>;
}

function RecordingMonitor({job, project, playerRef, effects, tracking}) {
  const [compare, setCompare] = useState(false);
  const {videoUrl: hostUrl, audioUrl, originalAudioUrl} = job.recording.media;
  const narrationUrl = compare ? originalAudioUrl : audioUrl;
  const inputProps = useMemo(() => ({hostUrl, narrationUrl, project, effects, tracking}),
    [hostUrl, narrationUrl, project, effects, tracking]);
  return <>
    <div className="wb-live-monitor">
      <Player ref={playerRef} component={RecordingFootage} inputProps={inputProps} controls acknowledgeRemotionLicense
        compositionWidth={project.width || 1080} compositionHeight={project.height || 1920}
        durationInFrames={project.frames} fps={project.fps} style={{width: '100%', height: '100%'}}/>
    </div>
    {originalAudioUrl && <div className="wb-live-actions">
      <strong>{compare ? '原声试听' : '人声已增强'}</strong>
      <button type="button" className="text-button" onClick={() => setCompare(value => !value)}>
        {compare ? '听增强版' : '对比原声'}
      </button>
      <small className="wb-muted-copy">{compare ? '仅切换试听，成片仍使用增强版。' : '已降噪、提亮人声并平衡音量。'}</small>
    </div>}
  </>;
}

const seconds = ms => `${(ms / 1000).toFixed(2)} 秒`;

function repairZeroDuration(segments) {
  let previousEnd = 0;
  let count = 0;
  const repaired = segments.map(segment => ({...segment, words: segment.words.map(word => {
    let next = word;
    if (Number.isInteger(word.begin_time) && word.begin_time === word.end_time && previousEnd < word.begin_time) {
      next = {...word, begin_time: Math.max(previousEnd, word.begin_time - 100)};
      count++;
    }
    previousEnd = word.end_time;
    return next;
  })}));
  return {segments: repaired, count};
}

function TranscriptEditor({transcript, media, seek, pause, locked, onAction, script}) {
  const key = `video-factory.transcript.${transcript.recordingRevision}.${transcript.transcriptRevision}`;
  const [initial] = useState(() => {
    let saved;
    try { saved = JSON.parse(sessionStorage.getItem(key)) || transcript; } catch { saved = transcript; }
    const repair = repairZeroDuration(saved.segments);
    return {draft: {...saved, segments: repair.segments}, count: repair.count};
  });
  const [draft, setDraft] = useState(initial.draft);
  const [active, setActive] = useState(0);
  const segments = draft.segments;
  const segment = segments[active];
  const words = segment?.words || [];
  const lastMs = Math.round(media.duration * 1000);

  function update(next) {
    setDraft(next);
    try { sessionStorage.setItem(key, JSON.stringify({segments: next.segments, silences: next.silences})); } catch {}
  }
  function editWords(next) {
    update({...draft, segments: segments.map((item, i) => i === active ? {...item, words: next} : item)});
  }
  function addWord(after) {
    const begin = words[after]?.end_time ?? words[0]?.begin_time ?? 0;
    const end = Math.min(words[after + 1]?.begin_time ?? lastMs, begin + 250);
    editWords([...words.slice(0, after + 1), {id: crypto.randomUUID(), text: '', begin_time: begin, end_time: end},
      ...words.slice(after + 1)]);
  }
  const gaps = [];
  let cursor = 0;
  for (const word of segments.flatMap(item => item.words)) {
    if (word.begin_time - cursor > 8000) gaps.push([cursor, word.begin_time]);
    cursor = word.end_time;
  }
  if (lastMs - cursor > 8000) gaps.push([cursor, lastMs]);
  const silences = draft.silences || [];
  const estimatedWords = initial.count || transcript.config?.timingRepairs || 0;
  const payload = {segments, silences, recordingRevision: transcript.recordingRevision,
    transcriptRevision: transcript.transcriptRevision};

  return <div className="wb-form-stack">
    {!!segments.length && <TranscriptCorrection segments={segments} initialScript={script} locked={locked}
      storageKey={`video.${transcript.recordingRevision}`}
      onSave={async next => {
        if (!await onAction('save_transcript', {...payload, segments: next})) return false;
        update({...draft, segments: next});
        return true;
      }}
      play={index => {
        const sentence = segments[index].words;
        seek(sentence[0].begin_time, true, sentence.at(-1).end_time);
      }} pause={pause}/>}
    {estimatedWords > 0 && <p className="wb-muted-copy">{estimatedWords} 个词的时间为估算值，请试听校对。</p>}
    {segments.length > 0 && <label className="wb-field">
      <span>当前段落</span>
      <Select aria-label="当前段落" value={active} onChange={index => {
        setActive(index);
        seek(segments[index].words[0]?.begin_time ?? 0);
      }} options={segments.map((item,i) => ({
        value:i, label:`${i+1} · ${seconds(item.words[0]?.begin_time ?? 0)} · ${item.words.map(word => word.text).join('').trim().slice(0,32)}`,
      }))}/>
    </label>}
    <div className="wb-script-readonly">{words.map(word => word.text).join('').trim() || '添加段落和词项后，可按时间试听并校对。'}</div>
    {transcript.rawSegments?.[active] && <details>
      <summary>原始识别</summary>
      <p>{transcript.rawSegments[active].text}</p>
    </details>}
    {segment && <details open={!words.length}><summary>逐词校对与时间调整</summary>
      <div className="wb-live-word-head"><span>口播文字</span><span>起点 ms</span><span>结束 ms</span></div>
      <ol className="wb-live-words">
        {words.map((word, index) => <li key={word.id}>
          <input aria-label={`第 ${index + 1} 词文字`} value={word.text} disabled={locked}
            onChange={event => editWords(words.map((item, i) => i === index ? {...item, text: event.target.value} : item))}/>
          {['begin_time', 'end_time'].map((field, i) => <input key={field} type="number" min={0} max={lastMs}
            aria-label={`第 ${index + 1} 词${i ? '终点' : '起点'}毫秒`} value={word[field]} disabled={locked}
            onChange={event => editWords(words.map((item, j) => j === index
              ? {...item, [field]: Number(event.target.value)} : item))}/>)}
          <button type="button" className="text-button" onClick={() => seek(word.begin_time, true, words.at(-1).end_time)}>试听</button>
          <button type="button" className="text-button" disabled={locked} aria-label={`在第 ${index + 1} 词后插入`} onClick={() => addWord(index)}>＋</button>
          <button type="button" className="text-button" disabled={locked} aria-label={`删除第 ${index + 1} 词`}
            onClick={() => editWords(words.filter((_, i) => i !== index))}>×</button>
        </li>)}
      </ol>
      {!words.length && <button className="secondary" disabled={locked} onClick={() => addWord(-1)}>添加词项</button>}
      <button className="text-button" disabled={locked} onClick={() => {
        setActive(Math.max(0, active - 1));
        update({...draft, segments: segments.filter((_, i) => i !== active)});
      }}>删除本段</button>
    </details>}
    <button className="secondary" disabled={locked} onClick={() => {
      setActive(segments.length);
      update({...draft, segments: [...segments, {id: crypto.randomUUID(), words: []}]});
    }}>新增段落</button>
    {gaps.map(gap => {
      const matched = span => span[0] === gap[0] && span[1] === gap[1];
      return <div className="wb-live-gap" key={gap.join('-')}>
        <button className="text-button" onClick={() => seek(gap[0], true)}>{seconds(gap[0])} – {seconds(gap[1])} 未识别到讲话</button>
        <label><input type="checkbox" disabled={locked} checked={silences.some(matched)}
          onChange={event => update({...draft, silences: event.target.checked ? [...silences, gap] : silences.filter(span => !matched(span))})}/>
          已试听，确认为停顿</label>
      </div>;
    })}
    <div className="wb-live-actions">
      <button className="secondary" disabled={locked || !segments.length} onClick={() => onAction('save_transcript', payload)}>保存校对</button>
      <button className="primary" disabled={locked || !segments.length} onClick={() => onAction('approve_transcript', payload)}>确认文字，设置动画</button>
    </div>
  </div>;
}

export function RecordingReview({job, busy, onAction, readOnly = false}) {
  const inputRef = useRef(null);
  const playerRef = useRef(null);
  const stopFrame = useRef(null);
  const uploadRef = useRef(null);
  const [file, setFile] = useState(null);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [retranscribe, setRetranscribe] = useState(false);
  const {transcript, error: transcriptError} = useTranscript(job, true);
  const info = job.recording || {};
  const media = info.media;
  const effects = media?.effects;
  const [original, setOriginal] = useState(false);
  const [showTracks, setShowTracks] = useState(false);
  const [analysis, setAnalysis] = useState(null);
  const tracking = analysis?.url === media?.trackingUrl ? analysis?.data : null;
  useEffect(() => {
    const url = media?.trackingUrl;
    if (!url) return;
    const controller = new AbortController();
    setOriginal(false);
    fetch(url, {signal: controller.signal}).then(async response => {
      if (!response.ok) throw new Error('无法读取手势轨迹，请重新分析。');
      const data = await response.json();
      if (!controller.signal.aborted) setAnalysis({url, data});
    }).catch(err => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [media?.trackingUrl]);
  const effectAction = (action, options) => onAction(action, {recordingRevision: info.recordingRevision, ...options});
  const changeEffect = (name, value) => {
    setOriginal(false);
    effectAction('set_host_effects', {background: effects.background, cutout: effects.cutout, gestures: effects.gestures, [name]: value});
  };
  const locked = busy || progress !== null || ['queued', 'running'].includes(job.status) || readOnly;
  const project = useMemo(() => media ? {frames: media.frames, fps: media.fps,
    width: media.width, height: media.height} : null,
    [media?.frames, media?.fps, media?.width, media?.height]);
  const recordedSource = job.sourceType === 'recording';
  const script = job.approvedNarration || job.draft?.narration || '';
  const lines = script.split(/\n+/).map(line => line.trim()).filter(Boolean);
  const visualTodos = [...new Set(lines.filter(line => /演示|录屏|截图|界面|点击|搜索|步骤|对比|图|结果/.test(line)))].slice(0, 6);
  const actual = transcript?.segments.map(item => item.words.map(word => word.text).join('').trim()) || [];
  const compared = script ? actual.filter(line => line && !script.includes(line)) : [];
  useEffect(() => () => {
    const xhr = uploadRef.current;
    if (xhr) {
      xhr.onload = xhr.onerror = xhr.onabort = null;
      xhr.abort();
    }
  }, []);

  useEffect(() => {
    const player = playerRef.current;
    if (!player) return;
    const clear = () => {stopFrame.current = null;};
    const onFrame = event => {
      if (stopFrame.current !== null && event.detail.frame >= stopFrame.current) {
        clear();
        player.pause();
      }
    };
    player.addEventListener('frameupdate', onFrame);
    player.addEventListener('pause', clear);
    player.addEventListener('ended', clear);
    return () => {
      clear();
      player.removeEventListener('frameupdate', onFrame);
      player.removeEventListener('pause', clear);
      player.removeEventListener('ended', clear);
    };
  }, [info.recordingRevision, project]);

  function seek(ms, play = false, endMs) {
    const player = playerRef.current;
    if (!player || !project) return;
    stopFrame.current = null;
    player.seekTo(Math.min(project.frames - 1, Math.max(0, Math.round(ms * project.fps / 1000))));
    if (endMs != null) stopFrame.current = Math.round(endMs * project.fps / 1000);
    if (play) player.play();
  }
  function upload() {
    if (!file || progress !== null || readOnly) return;
    if (file.size > info.maxBytes) {
      setError('文件超过上传上限，请重新压缩或缩短视频。');
      return;
    }
    const xhr = new XMLHttpRequest();
    uploadRef.current = xhr;
    setProgress(0);
    setError('');
    xhr.open('POST', `/api/jobs/${job.id}/recording?version=${job.version}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-Filename', encodeURIComponent(file.name));
    xhr.upload.onprogress = event => {
      if (event.lengthComputable) setProgress(Math.round(100 * event.loaded / event.total));
    };
    const done = message => {
      setProgress(null);
      setError(message);
      uploadRef.current = null;
    };
    xhr.onerror = () => done('上传中断，请重试。');
    xhr.onabort = () => done('已取消上传。');
    xhr.onload = () => {
      if (xhr.status === 202) {
        setFile(null);
        if (inputRef.current) inputRef.current.value = '';
        done('');
        return;
      }
      try { done(JSON.parse(xhr.responseText).error || '上传失败，请重试。'); } catch { done('上传失败，请重试。'); }
    };
    xhr.send(file);
  }
  return <section className="wb-workspace wb-live-workspace" aria-label="录制">
    <div className={`wb-three-col${media ? '' : ' is-importing'}`}>
      <aside className="wb-pane wb-pane-left">
        <div className="wb-pane-header">
          <h2 className="wb-pane-title">{recordedSource ? '已有口播视频' : '准备录制'}</h2>
          {!recordedSource && <button className="text-button" onClick={async () => {
            try {
              await navigator.clipboard.writeText(lines.join('\n\n'));
              setCopied(true);
            } catch { setError('无法写入剪贴板，可选中提词稿手动复制。'); }
          }}>{copied ? '已复制' : '复制提词稿'}</button>}
        </div>
        <div className="wb-form-stack">
          {recordedSource ? <p className="wb-muted-copy">核对视频中讲述的内容。AI 将按你的讲述节奏安排动画和图解。</p>
            : <div className="wb-script-readonly">{lines.join('\n\n')}</div>}
          {visualTodos.length > 0 && <details>
            <summary>待准备画面（{visualTodos.length}）</summary>
            <ul>{visualTodos.map(line => <li key={line}>{line}</li>)}</ul>
          </details>}
          {media && <section className="wb-form-stack" aria-label="人像与手势">
            {!readOnly && <HostBackground job={job} onAction={onAction} disabled={locked} onPreview={() => setOriginal(false)}/>}
            {effects && <>
              <small className="wb-muted-copy">识别到人物的帧占 {Math.round(effects.visibleFrames / media.frames * 100)}%
                · {effects.gestureCount} 段手势</small>
              <label><input type="checkbox" checked={effects.gestures} disabled={locked || !effects.gestureCount}
                onChange={e => changeEffect('gestures', e.target.checked)}/> 手势联动动画</label>
              <label><input type="checkbox" checked={showTracks} disabled={!effects.handTracks}
                onChange={e => setShowTracks(e.target.checked)}/> 监看手部轨迹（仅预览）</label>
              <button type="button" className="text-button" onClick={() => setOriginal(value => !value)}>
                {original ? '查看处理效果' : '对照原片'}</button>
              {!effects.gestureCount && <small className="wb-muted-copy">未识别到可用手势。</small>}
              {tracking?.gestures.length > 0 && <details><summary>定位手势</summary>
                {tracking.gestures.map(g => <button type="button" className="text-button"
                  key={g.hand + '-' + g.start} onClick={() => {
                    setOriginal(false); setShowTracks(true); seek((g.start + 2) * 1000 / media.fps);
                  }}>{(g.start / media.fps).toFixed(2)} 秒 · {gestureLabels[g.kind]}</button>)}
              </details>}
            </>}
          </section>}
        </div>
      </aside>
      <div className="wb-pane wb-live-monitor-pane">
        <div className="wb-pane-header">
          <h2 className="wb-pane-title">{!media ? (recordedSource ? '导入口播视频' : '导入口播视频')
            : effects && !original ? '人像与手势监看' : '原素材监看'}</h2>
        </div>
        {project && <RecordingMonitor key={info.recordingRevision} {...{job, project, playerRef}}
          effects={original ? null : effects} tracking={!original && showTracks ? tracking : null}/>}
        {media && <p className="wb-muted-copy">{media.filename} · {media.duration.toFixed(2)} 秒 · {media.sourceWidth} × {media.sourceHeight}</p>}
        {info.pendingFilename && <p className="wb-muted-copy" role="status">正在处理：{info.pendingFilename}</p>}
        {!readOnly && <div className="wb-form-stack wb-live-upload">
          <label className="wb-field">
            <span className={media ? undefined : 'sr-only'}>{media ? '替换视频' : '选择视频文件'}</span>
            <input ref={inputRef} type="file" accept=".mp4,.mov,video/mp4,video/quicktime"
              disabled={progress !== null || busy || job.cancelRequested || job.pauseRequested}
              onChange={event => {setFile(event.target.files[0] || null); setError('');}}/>
          </label>
          <small className="wb-muted-copy">MP4 / MOV · 竖屏带原声 · 最长 {info.maxSeconds} 秒 · 最大 {Math.round(info.maxBytes / 1024 / 1024)} MiB</small>
          {(!media || file) && <small className="wb-muted-copy">上传后在本机自动降噪、提亮人声并平衡音量，保留原声供对比。</small>}
          {media && file && <p className="wb-muted-copy">替换后需重新识别、对齐分镜、审核样片和确认导出。</p>}
          {progress !== null ? <div className="wb-live-actions">
            <progress value={progress} max={100} aria-label="上传进度"/><span>{progress}%</span>
            <button className="text-button" onClick={() => uploadRef.current?.abort()}>取消上传</button>
          </div> : <button className="primary" disabled={!file || busy || job.cancelRequested || job.pauseRequested} onClick={upload}>
            {media ? '上传并替换视频' : '导入并检查视频'}
          </button>}
        </div>}
        {error && <p className="inline-error" role="alert">{error}</p>}
      </div>
      {media && <aside className="wb-pane wb-pane-right">
        <div className="wb-pane-header"><h2 className="wb-pane-title">核对口播文字</h2></div>
        {transcriptError && <p className="inline-error" role="alert">{transcriptError}</p>}
        {info.phase === 'transcribing' && locked && <SkeletonLines rows={5} label="正在识别讲述内容…"/>}
        {!readOnly && !(info.phase === 'transcribing' && locked) && <div className="wb-live-actions">
          <button className={transcript ? "secondary" : "primary"} disabled={locked} onClick={() => {
            if (transcript) setRetranscribe(true);
            else onAction('transcribe_recording');
          }}>{transcript ? '重新识别' : '识别讲述内容'}</button>
          {!info.transcriptRevision && (info.phase === 'ready_to_transcribe' || (info.phase === 'transcribing' && !locked)) &&
            <button className="text-button" disabled={locked} onClick={() => onAction('manual_transcript')}>手动录入文字和时间</button>}
        </div>}
        {retranscribe && <div className="wb-form-stack">
          <p>重新识别会生成新版本，须再次校对。</p>
          <button className="secondary" disabled={locked} onClick={() => {setRetranscribe(false); onAction('transcribe_recording');}}>确认重新识别</button>
          <button className="text-button" onClick={() => setRetranscribe(false)}>取消</button>
        </div>}
        {compared.length > 0 && <details className="wb-live-diff">
          <summary>讲述与提词稿差异（{compared.length}）</summary>
          <ul>{compared.map((line, index) => <li key={index}>{line}</li>)}</ul>
        </details>}
        {info.transcriptRevision > 0 && !transcript && !transcriptError && (
          <SkeletonLines rows={5} label="正在读取口播文字…"/>
        )}
        {transcript && (readOnly ? <div className="wb-script-readonly">{actual.join('\n\n')}</div> :
          <TranscriptEditor key={`${transcript.recordingRevision}:${transcript.transcriptRevision}`}
            {...{transcript, media, seek, onAction, script}} pause={() => playerRef.current?.pause()}
            locked={locked || info.phase === 'preparing'}/>)}
      </aside>}
    </div>
    {readOnly && <footer className="wb-bottom-bar"><button className="secondary" disabled={busy}
      onClick={() => onAction('return_recording')}>返回录制</button></footer>}
  </section>;
}
