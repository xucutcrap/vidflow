import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Select} from 'antd';
import {ProjectRestyle, VisualChoice} from './video-styles';
import {ShotDirection, StyleReview} from './shot-direction';
import {assetLabel, missingReference, newDirection, sampleIndices, storyboardScenes} from './reference-evidence.mjs';
import {SkeletonLines, SkeletonMedia, effortOptions, selectClassNames} from './ui';
import {Player} from '@remotion/player';
import {Film} from '../video/film';
import {liveMediaProps, useTranscript} from './recording-review';
import {HostEvents, HostPreferences, hostFeedback, storyboardEvents} from './host-events';
import {HostBackground} from './host-background';
import {storyboardConnectionError} from './workflow';
import {currentScenarioVisuals} from '../video/replica';
import {replaceCharacter, suggestedCharacter} from './character-replacement.mjs';
import {
  captionLocalSeconds,
  formatDurationLabel,
  formatShortSeconds,
  parseSceneErrorLocation,
  recommendReason,
} from './timeline-math.mjs';

export const assetBase = job => `/api/jobs/${job.id}/evidence/`;

const blankRect = [0.1, 0.12, 0.8, 0.76];
const emptyList = [];


const shotEditFields = [
  ['title', '主画面标题'],
  ['visualAction', '主体动作'],
  ['camera', '机位与景别'],
];

function shotStatus(shot, needsApproval) {
  if (shot?.active === 'repairing') return ['working', '返修中'];
  if (shot?.active === 'generating') return ['working', '生成中'];
  if (shot?.error) return ['error', '失败'];
  if (shot?.queued) return ['working', '返修排队'];
  if (needsApproval) return ['working', '待确认'];
  return shot?.preview ? ['ready', '可预览'] : ['idle', '待生成'];
}

function ShotPreview({job, index, version}) {
  const jobId = job.id;
  const {hostUrl, narrationUrl} = liveMediaProps(job);
  const [result, setResult] = useState(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`/api/jobs/${jobId}/shots/${index}`, {signal: controller.signal});
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || '读取预览失败。');
        if (!controller.signal.aborted) setResult(previous => previous?.version === data.version && !previous.error ? previous : data);
      } catch (error) {
        if (!controller.signal.aborted) setResult(previous => ({...previous, error: error.message}));
      }
    }
    load();
    return () => controller.abort();
  }, [jobId, index, version, retry]);
  const timeline = result?.timeline;
  const width = timeline?.width || 1080;
  const height = timeline?.height || 1920;
  const inputProps = useMemo(() => timeline ? {
    project: timeline,
    narrationUrl, hostUrl,
    assetBase: `/api/jobs/${jobId}/evidence/`,
  } : null, [jobId, timeline, narrationUrl, hostUrl]);

  return <>
    {timeline && <div className="wb-shot-player" style={{aspectRatio: `${width} / ${height}`,
      width: `min(100%, 840px, ${55 * width / height}vh)`}}>
      <Player key={result.version} component={Film}
        durationInFrames={timeline.frames} compositionWidth={width}
        compositionHeight={height} fps={timeline.fps}
        controls clickToPlay acknowledgeRemotionLicense
        style={{width: '100%', height: '100%'}} inputProps={inputProps}/>
    </div>}
    {result?.error ? <div className="wb-working-actions">
      <p className="inline-error" role="alert">{result.error}</p>
      <button type="button" className="text-button" onClick={() => setRetry(count => count + 1)}>重新加载预览</button>
    </div> : result?.version !== version && <SkeletonMedia aspect={`${width} / ${height}`} label="正在加载本镜画面…"/>}
    {result?.spoken && <p className="wb-audition-spoken">{result.spoken}</p>}
    <StyleReview review={timeline?.styleReview} firstIndex={index - (timeline?.sampleSceneOffset || 0)}/>
  </>;
}

function ShotRevision({index, scene, shot, keyPending, batchId, busy, onAction}) {
  const [edits, setEdits] = useState({});
  const [feedback, setFeedback] = useState(null);
  const pending = Boolean(shot?.active || shot?.queued);
  const locked = busy || pending || !shot?.preview;
  const details = {sceneIndex: index, preview: shot?.preview, batchId};
  const draftEdits = {...shot?.revision?.edits, ...edits};
  const draftFeedback = feedback ?? shot?.revision?.feedback ?? '';

  async function submit(event) {
    event.preventDefault();
    if (locked) return;
    const done = await onAction('redo_visual_shot', {...details, edits: draftEdits, feedback: draftFeedback});
    if (done) {
      setEdits({});
      setFeedback(null);
    }
  }

  return <form className="wb-form-stack" onSubmit={submit}>
    {shot?.error && <p className="inline-error" role="alert">{shot.error}</p>}
    {shot?.error && <button type="button" className="secondary" disabled={busy}
      onClick={() => onAction('retry_visual_shot', details)}>重试本镜</button>}
    {keyPending && <button type="button" className="primary" disabled={locked || !!shot?.error}
      onClick={() => onAction('approve_revised_key', details)}>确认新版关键镜</button>}
    {shotEditFields.map(([name, label]) => <label key={name} className="wb-field">
      <span>{label}</span>
      <textarea rows={name === 'title' ? 1 : 2} maxLength={500} required={name === 'title'} disabled={locked}
        value={draftEdits[name] ?? scene[name] ?? ''}
        onChange={event => setEdits(previous => ({...previous, [name]: event.target.value}))}/>
    </label>)}
    {shot?.preview && <>
      {scene.shotType !== 'evidence' && <label className="wb-field">
        <span>返修意见（可选）</span>
        <textarea rows={2} maxLength={500} disabled={locked} value={draftFeedback}
          onChange={event => setFeedback(event.target.value)}/>
      </label>}
      <button type="submit" className="secondary" disabled={locked || (scene.shotType === 'evidence' && !Object.keys(draftEdits).length)}>
        {pending ? '等待本镜返修' : scene.shotType === 'evidence' ? '更新本镜文案' : '重做本镜'}
      </button>
    </>}
  </form>;
}

function AssetLibrary({job, assets, addAsset, busy, setUploading}) {
  const [error, setError] = useState('');

  async function upload(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setUploading(true);
    setError('');
    try {
      const response = await fetch(`/api/jobs/${job.id}/evidence?version=${job.version}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Filename': encodeURIComponent(file.name),
        },
        body: file,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '素材上传失败。');
      addAsset(result);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setUploading(false);
    }
  }

  return <div className="wb-asset-lib">
    <label className="secondary wb-btn-sm wb-upload-btn">
      上传截图或录屏
      <input type="file" accept=".png,.jpg,.jpeg,.webp,.mp4,.mov,.webm" disabled={busy} onChange={upload}/>
    </label>
    {assets.length > 0 && <ul className="wb-asset-list">
      {assets.map(asset => <li key={asset.id}>
        <a title={assetLabel(asset, assets)} href={assetBase(job) + asset.file} target="_blank" rel="noreferrer">
          {assetLabel(asset, assets)}
        </a>
        <span className="wb-mono">
          {asset.kind === 'video' ? `${Number(asset.duration || 0).toFixed(1)}s` : `${asset.width || '?'}×${asset.height || '?'}`}
        </span>
      </li>)}
    </ul>}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </div>;
}

function CropEditor({url, asset, value, onChange, trim, disabled}) {
  const [draft, setDraft] = useState(null);
  const [origin, setOrigin] = useState(null);
  const rect = draft || value || blankRect;

  function point(event) {
    const box = event.currentTarget.getBoundingClientRect();
    return [
      Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)),
      Math.max(0, Math.min(1, (event.clientY - box.top) / box.height)),
    ];
  }

  function region(event) {
    const end = point(event);
    const rounded = n => Number(n.toFixed(3));
    const [left, top, right, bottom] = [
      Math.min(origin[0], end[0]),
      Math.min(origin[1], end[1]),
      Math.max(origin[0], end[0]),
      Math.max(origin[1], end[1]),
    ].map(rounded);
    return [left, top, rounded(right - left), rounded(bottom - top)];
  }

  return <div className="wb-crop-wrap">
    <div
      className="explainer-crop" title="拖动框选讲解区域"
      style={{
        aspectRatio: `${asset.width || 16} / ${asset.height || 9}`,
        maxWidth: Math.min(520, 340 * (asset.width || 16) / (asset.height || 9)),
      }}
      onPointerDown={event => {
        if (disabled || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        setOrigin(point(event));
      }}
      onPointerMove={event => {if (origin) setDraft(region(event));}}
      onPointerUp={event => {
        if (origin) {
          const next = region(event);
          if (next[2] >= 0.02 && next[3] >= 0.02) onChange(next);
        }
        setDraft(null);
        setOrigin(null);
      }}
      onPointerCancel={() => {setDraft(null); setOrigin(null);}}>
      {asset.kind === 'video'
        ? <video src={url} muted preload="metadata" playsInline
            ref={video => {if (video?.readyState && Math.abs(video.currentTime - trim) > 0.03) video.currentTime = trim;}}
            onLoadedMetadata={event => {event.currentTarget.currentTime = trim;}}/>
        : <img src={url} alt="原始素材"/>}
      <span aria-hidden style={{
        left: `${rect[0] * 100}%`,
        top: `${rect[1] * 100}%`,
        width: `${rect[2] * 100}%`,
        height: `${rect[3] * 100}%`,
      }}/>
    </div>
    <div className="explainer-coordinates">
      {['左 (x)', '上 (y)', '宽 (w)', '高 (h)'].map((label, idx) => <label key={label}>
        {label}
        <input type="number" step=".01" min={0} max={1} disabled={disabled}
          value={value?.[idx] ?? blankRect[idx]}
          onChange={event => {
            const next = [...(value || blankRect)];
            next[idx] = Number(event.target.value);
            onChange(next);
          }}/>
      </label>)}
    </div>
  </div>;
}

function KeyShotWorkspace({job, onAction, locked, onSelectShot, restyle}) {
  const record = job.storyboardText;
  const sample = job.keySample;
  const recommended = typeof record?.recommended === 'number' ? record.recommended : 0;
  const makingSample = job.storyboardPhase === 'sample_generating';
  const sampleWorking = makingSample && ['queued', 'running'].includes(job.status);
  const [choice, setChoice] = useState(() => makingSample ? (job.sampleScene ?? recommended) : (sample?.sceneIndex ?? recommended));
  const [inspecting, setInspecting] = useState(null);
  const samplePlayer = useRef(null);
  function selectChoice(index) {
    setInspecting(null);
    setChoice(index);
    onSelectShot?.(index);
  }
  const timeline = sample?.timeline;
  const requiresUpgrade = !!timeline && !currentScenarioVisuals(job, timeline);
  const mismatched = !!sample && sample.sceneIndex !== choice;
  const canApprove = !makingSample && !!sample && !requiresUpgrade && !mismatched && timeline?.styleReview?.status !== 'blocked';

  useEffect(() => {
    setInspecting(null);
    setChoice(makingSample ? (job.sampleScene ?? recommended) : (sample?.sceneIndex ?? recommended));
  }, [job.id, makingSample, job.sampleScene, sample?.sceneIndex, recommended]);

  const scenes = record?.scenes || [];
  const timing = record?.timing || [];
  const sampleScene = sample ? scenes[sample.sceneIndex] : null;
  const showingSample = !makingSample && timeline && !mismatched && !requiresUpgrade;
  const sampleShots = sampleIndices(sample);
  const inspectionIndex = showingSample && sampleShots.includes(inspecting) ? inspecting : choice;
  const selectedScene = scenes[inspectionIndex] || scenes[0];
  function inspectSample(index) {
    const scene = timeline.scenes[sampleShots.indexOf(index)];
    if (!scene) return;
    samplePlayer.current?.pause();
    samplePlayer.current?.seekTo(scene.start);
    setInspecting(index);
  }
  const sampleFps = timeline?.fps || 30;
  const sampleAudioStart = timeline?.audioStart || 0;

  const {hostUrl, narrationUrl} = liveMediaProps(job);
  const samplePlayerInputProps = useMemo(() => timeline ? ({
    project: timeline,
    narrationUrl, hostUrl,
    assetBase: assetBase(job),
  }) : null, [timeline, job.id, narrationUrl, hostUrl]);

  const sampleCaptions = useMemo(() => {
    if (!timeline?.captions?.length) return [];
    return timeline.captions.map(cue => ({
      ...cue,
      local: captionLocalSeconds(cue, sampleFps, sampleAudioStart),
    }));
  }, [timeline, sampleFps, sampleAudioStart]);

  return <section className="wb-workspace wb-keyshot-workspace" aria-labelledby="key-shot">
    <div className="wb-three-col">
      {/* Left: Confirmed shots with recommendation & generated sample badges */}
      <aside className="wb-pane wb-pane-left" aria-label="可选代表镜头">
        <div className="wb-pane-header">
          <span className="wb-pane-title" id="key-shot">选择关键镜头</span>
          <span className="wb-mono wb-muted">{scenes.length} 镜</span>
        </div>
        <div className="wb-keyshot-select-wrap">
          <label className="wb-field">
            <span>试看镜号</span>
            <Select
              className="workbench-select"
              classNames={selectClassNames}
              aria-label="选择试看镜头"
              disabled={locked}
              value={choice}
              onChange={selectChoice}
              options={scenes.map((scene, i) => ({
                value: i,
                label: `第 ${i + 1} 镜 · ${scene.title}${i === recommended ? '（推荐）' : ''}`,
              }))}
            />
          </label>
        </div>
        <div className="wb-rail-list">
          {scenes.map((scene, i) => {
            const t = timing[i];
            const isRec = i === recommended;
            const isSampled = sampleShots.includes(i);
            return <button key={i} type="button"
              className={`wb-rail-item${choice === i ? ' is-active' : ''}`}
              aria-pressed={choice === i}
              onClick={() => selectChoice(i)}>
              <div className="wb-rail-item-top">
                <span className="wb-shot-num wb-mono">{String(i + 1).padStart(2, '0')}</span>
                {t && <span className="wb-mono wb-muted">{formatShortSeconds(t.start)}</span>}
                <span className="wb-rail-tags">
                  {isRec && <span className="wb-pill wb-pill-accent">推荐</span>}
                  {isSampled && <span className="wb-pill wb-pill-done">样片</span>}
                  {makingSample && job.sampleScene === i && <span className={`wb-shot-state is-${job.status === 'failed' ? 'error' : 'working'}`}>
                    {sampleWorking ? '生成中' : job.status === 'failed' ? '失败' : '待继续'}
                  </span>}
                </span>
              </div>
              <strong className="wb-rail-title">{scene.title}</strong>
              <span className="wb-rail-sub">
                {job.scenario.shotTypes[scene.shotType]} · {scene.beats?.length || 0} 拍
                {t ? ` · ${(t.end - t.start).toFixed(1)}s` : ''}
              </span>
            </button>;
          })}
        </div>
      </aside>

      {/* Sample player or pending brief */}
      <section className="wb-monitor-column" aria-label="关键镜头试看">
        <div className="wb-monitor-bar">
          <div className="wb-monitor-meta">
            <span className="wb-monitor-badge">{showingSample && sampleShots.length > 1
              ? `连续试看 · 第 ${sampleShots[0] + 1}–${sampleShots.at(-1) + 1} 镜`
              : showingSample ? `当前样片：第 ${sample.sceneIndex + 1} 镜` : `第 ${choice + 1} 镜`}</span>
            <span className="wb-monitor-shot-label">
              {selectedScene?.title || (showingSample && sampleScene?.title)}
            </span>
          </div>
          {showingSample && <span className="wb-mono wb-monitor-tc">
            全片 {formatShortSeconds(sampleAudioStart / sampleFps)} – {formatShortSeconds((sampleAudioStart + timeline.frames) / sampleFps)}
            {' '}({(timeline.frames / sampleFps).toFixed(1)}s)
          </span>}
        </div>

        {showingSample && timeline.hostLayoutIssues?.length > 0 && <div className="wb-monitor-warn" role="status">
          真人可能遮挡{[...new Set(timeline.hostLayoutIssues.map(issue => issue.object))].join('、')}，可返回分镜调整锁定位置。
        </div>}
        {requiresUpgrade && <div className="wb-monitor-warn" role="status">
          请重新生成关键镜头试看，再继续制作其余镜头。
        </div>}

        <div className="wb-monitor-well">
          {showingSample && samplePlayerInputProps ? <div className="wb-monitor-frame"
            style={{'--monitor-ratio': (timeline.width || 1080) / (timeline.height || 1920)}}>
            <Player ref={samplePlayer}
              key={`${sample.sceneIndex}:${job.version}`}
              component={Film}
              durationInFrames={timeline.frames}
              compositionWidth={timeline.width || 1080}
              compositionHeight={timeline.height || 1920}
              fps={sampleFps}
              controls
              clickToPlay
              acknowledgeRemotionLicense
              style={{width: '100%', height: '100%'}}
              inputProps={samplePlayerInputProps}
            />
          </div> : <div className="wb-monitor-placeholder">
            <span className="wb-placeholder-kicker">第 {choice + 1} 镜 · {sampleWorking && choice === job.sampleScene ? '正在生成试看' : '尚未生成试看'}</span>
            <h3>{selectedScene?.title}</h3>
            <p className="wb-placeholder-spoken">「{selectedScene?.anchor}」</p>
            {selectedScene?.takeaway && <p className="wb-placeholder-takeaway">观众看懂：{selectedScene.takeaway}</p>}
          </div>}
        </div>

        {showingSample && sampleCaptions.length > 0 && <div className="wb-sample-captions">
          <span className="wb-caption-tag">样片字幕（局部时间）</span>
          <div className="wb-sample-caption-list">
            {sampleCaptions.map((cue, idx) => <span key={idx} className="wb-sample-caption-chip">
              <em className="wb-mono">{formatShortSeconds(cue.local.start)}</em> {cue.text}
            </span>)}
          </div>
        </div>}
      </section>

      {/* Right: Recommendation reason + Selected shot info */}
      <aside className="wb-pane wb-pane-right" aria-label="关键镜头说明">
        <div className="wb-pane-header">
          <span className="wb-pane-title">第 {inspectionIndex + 1} 镜信息</span>
          <span className="wb-pill">{job.scenario.shotTypes[selectedScene?.shotType]}</span>
        </div>

        <div className="wb-recommend-card">
          <span className="wb-field-label">推荐理由 · 第 {recommended + 1} 镜</span>
          <p>{recommendReason(scenes[recommended], recommended)}</p>
        </div>

        {selectedScene && <>
          {showingSample && sampleShots.length > 1 && <div className="wb-evidence-actions" aria-label="定位样片镜头">
            {sampleShots.map(i => <button key={i} type="button" className="secondary wb-btn-sm"
              aria-pressed={inspectionIndex === i} onClick={() => inspectSample(i)}>
              第 {i + 1} 镜{i === choice ? '（关键镜）' : ''}
            </button>)}
          </div>}
          {showingSample && <StyleReview review={timeline.styleReview} firstIndex={sampleShots[0]} onSelect={inspectSample}/>}
          <ShotDirection scene={selectedScene} assets={job.evidence}/>
          <div className="wb-inspector-section">
            <div className="wb-field-label">镜头标题与目标</div>
            <h3 className="wb-inspector-heading">{selectedScene.title}</h3>
            <p className="wb-inspector-takeaway">{selectedScene.takeaway}</p>
          </div>

          <div className="wb-inspector-section">
            <div className="wb-field-label">本镜切点原话</div>
            <p className="wb-spoken-box">{selectedScene.anchor}</p>
          </div>

          {((!selectedScene.direction && selectedScene.visualAction) || selectedScene.camera) && <div className="wb-inspector-section wb-kv-list">
            {!selectedScene.direction && selectedScene.visualAction && <div><span className="wb-field-label">主体动作</span><p>{selectedScene.visualAction}</p></div>}
            {selectedScene.camera && <div><span className="wb-field-label">机位与景别</span><p>{selectedScene.camera}</p></div>}
          </div>}

          <div className="wb-inspector-section">
            <div className="wb-field-label">动作拍点（{selectedScene.beats?.length || 0} 拍）</div>
            <ol className="wb-plain-beats">
              {(selectedScene.beats || []).map((beat, idx) => <li key={idx}>
                <strong>{beat.label}</strong>
                {beat.value && <span> · {beat.value}</span>}
                <small>原话：「{beat.cue}」</small>
              </li>)}
            </ol>
          </div>
        </>}
      </aside>
    </div>

    <footer className="wb-bottom-bar">
      <div className="wb-bottom-meta">
        {makingSample && <span role="status">{job.error || job.progressText || (sampleWorking ? '正在生成试看…' : '试看待继续')}</span>}
        {!makingSample && sample && mismatched && <span>所选镜头已更改，请更新试看。</span>}
      </div>
      <div className="wb-bottom-actions">
        {!makingSample && restyle}
        {!makingSample && <button type="button" className="secondary" disabled={locked}
          onClick={() => onAction('edit_storyboard_text')}>返回分镜编辑</button>}
        {!makingSample && <button type="button" className={canApprove ? 'secondary' : 'primary'} disabled={locked}
          onClick={() => onAction('generate_key_sample', {sceneIndex: choice})}>
          {requiresUpgrade ? '更新为新版试看' : sample ? `更新第 ${choice + 1} 镜试看` : `生成第 ${choice + 1} 镜试看`}
        </button>}
        {canApprove && <button type="button" className="primary" disabled={locked}
          onClick={() => onAction('approve_key_sample')}>确认关键镜头，制作余镜</button>}
      </div>
    </footer>
  </section>;
}

function CharacterReplacement({scenes, updateBoard, locked, setIndex}) {
  const [{from, to}, setNames] = useState(() => suggestedCharacter(scenes));
  const [last, setLast] = useState(null);
  const source = from.trim();
  const target = to.trim();
  const preview = useMemo(() => replaceCharacter(scenes, source, target), [scenes, source, target]);
  const affected = new Set(preview.changes.map(change => change.index));
  const canUndo = last?.after === scenes;
  const applied = canUndo && source === last.source && target === last.target;
  return <details className="wb-inspector-secondary wb-character">
    <summary>全片替换角色{preview.count > 0 && <span>{affected.size} 镜 · {preview.count} 处</span>}</summary>
    <div className="wb-secondary-body">
      <div className="wb-two-inputs">
        <label className="wb-field"><span>原角色</span>
          <input value={from} placeholder="像素猫" disabled={locked} maxLength={60}
            onChange={e => setNames({from: e.target.value, to})}/>
        </label>
        <label className="wb-field"><span>换成</span>
          <input value={to} placeholder="像素卡通小人" disabled={locked} maxLength={100}
            onChange={e => setNames({from, to: e.target.value})}/>
        </label>
      </div>
      <small className="wb-muted-copy">只改图解的主体、机位和动作拍，保留口播、词锚和真人位置。可在下方预览用词和配色。</small>
      {canUndo && <div role="status" className="wb-character-done">已替换 {last.count} 处
        <button type="button" className="text-button" disabled={locked} onClick={() => {
          updateBoard(last.before);
          setLast(null);
        }}>撤销本次替换</button>
      </div>}
      {preview.count > 0 && !applied ? <>
        <div className="wb-character-preview" aria-label="替换预览">
          {preview.changes.map(({index, field, result}) =>
            <button type="button" key={index + field} onClick={() => setIndex(index)}>
              <strong>第 {index + 1} 镜 · {field}</strong>
              {result.split(target).map((part, i) => <React.Fragment key={i}>
                {i > 0 && <mark>{target}</mark>}{part}
              </React.Fragment>)}
            </button>)}
        </div>
        <button type="button" className="secondary" disabled={locked} onClick={() => {
          setLast({before: scenes, after: preview.scenes, count: preview.count, source, target});
          updateBoard(preview.scenes);
          setIndex(preview.changes[0].index);
        }}>替换到草稿 · {affected.size} 镜 {preview.count} 处</button>
      </> : !applied && source && target && <small role="status">
        {source === target ? '请填写不同的角色。' : '图解描述中没有找到这个原词。'}
      </small>}
    </div>
  </details>;
}

export function ExplainerReview({job, busy, onAction, modelProps, actionError = '', clearActionError, shotSelection, readOnly = false}) {
  const phase = job.storyboardPhase;
  const [visual, setVisual] = useState({});
  const [paceChoice, setPaceChoice] = useState(null);
  const live = job.productionMode === 'live_host';
  const producing = (phase === 'visual_generating' || (phase === 'complete' && job.shotProgress))
    && Boolean(live || job.referenceProfile || job.scenario?.id === 'reference-replica');
  const {transcript, error: transcriptError} = useTranscript(job, live && !producing);
  const words = useMemo(() => transcript?.segments.flatMap(item => item.words) || [], [transcript]);
  const draftStorageKey = `video-factory.explainer.${job.id}`;
  // Evidence is refreshed on every poll. Only a new board should restart auto-alignment.
  const serverScenes = useMemo(() => storyboardScenes(job.storyboardText?.scenes || emptyList),
    [job.storyboardText?.scenes]);
  const serverHost = job.storyboardText?.hostEvents || emptyList;
  // Follow saved changes on other tabs until this editor has actual local edits.
  const [localBoard, setLocalBoard] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(draftStorageKey) || 'null');
      if (saved?.version === job.version && Array.isArray(saved.scenes)) {
        return {...saved, scenes: storyboardScenes(saved.scenes, job.evidence)};
      }
    } catch {}
    return null;
  });
  const scenes = localBoard?.scenes ?? serverScenes;
  const hostDraft = Array.isArray(localBoard?.hostEvents) ? localBoard.hostEvents : serverHost;
  const hostEvents = useMemo(() => live ? storyboardEvents(scenes, hostDraft) : undefined, [live, scenes, hostDraft]);
  const [localIndex, setLocalIndex] = useState(0);
  const [index, setIndex] = shotSelection || [localIndex, setLocalIndex];
  const [activeCropBeat, setActiveCropBeat] = useState(0);
  const [model, setModel] = useState(job.storyboardModelId || job.modelId || modelProps.modelId || '');
  const [fastStoryboard, setFastStoryboard] = useState(job.fastStoryboard ?? (!live && phase === 'text_setup'));
  const [effort, setEffort] = useState(job.storyboardReasoningEffort || (fastStoryboard ? 'low' : job.reasoningEffort || 'high'));
  const [feedback, setFeedback] = useState('');
  const [preferences, setPreferences] = useState({});
  const direction = live ? hostFeedback(preferences, feedback) : feedback;
  const [uploaded, setUploaded] = useState([]);
  const [uploading, setUploading] = useState(false);

  // Alignment state (strictly read-only POST /api/jobs/{id}/alignment)
  const [alignment, setAlignment] = useState(null);
  const [alignState, setAlignState] = useState('dirty'); // 'dirty' | 'checking' | 'aligned' | 'error'
  const [alignError, setAlignError] = useState('');
  const [errorLocation, setErrorLocation] = useState({sceneIndex: null, beatIndex: null, field: null});
  const alignSeqRef = useRef(0);
  const alignAbortRef = useRef(null);

  // Audio audition state for shot-by-shot spoken playback
  const audioRef = useRef(null);
  const stopAtRef = useRef(null);
  const [auditionPlaying, setAuditionPlaying] = useState(false);
  const [auditionTime, setAuditionTime] = useState(0);

  const models = modelProps.modelProvider?.visibleModels || [];
  useEffect(() => {
    if (models.length && !models.includes(model)) setModel(models[0]);
  }, [models, model]);

  // Clamp selected shot index if scene count changes
  useEffect(() => {
    if (scenes.length > 0 && index >= scenes.length) setIndex(scenes.length - 1);
  }, [scenes.length, index]);

  const locked = busy || uploading || job.status !== 'review' || readOnly;
  const speedChoice = !live && <label className="wb-field">
    <span>制作方式</span>
    <Select className="workbench-select" classNames={selectClassNames} aria-label="制作方式"
      value={fastStoryboard ? 'fast' : 'detail'} disabled={locked}
      options={[{value: 'fast', label: '快速 · 连续动作'}, {value: 'detail', label: '精细 · 逐拍设计'}]}
      onChange={value => {
        setFastStoryboard(value === 'fast');
        setEffort(value === 'fast' ? 'low' : job.reasoningEffort || 'high');
      }}/>
    <small className="wb-muted-copy">{fastStoryboard
      ? '按观点合并短镜头，优先在同一画面里完成连续动作。可单独调整推理强度。'
      : '逐拍规划构图和动作，适合复杂表演或指定切镜。'}</small>
  </label>;
  const hostOptions = live && <HostPreferences values={preferences} onChange={setPreferences}
    disabled={locked} excess={direction.length - 500}/>;
  const assets = useMemo(
    () => [...new Map([...(job.evidence || []), ...uploaded].filter(a => !a.generated).map(item => [item.id, item])).values()],
    [job.evidence, uploaded],
  );
  const editing = phase === 'text_review';
  const boardScenes = producing ? serverScenes : scenes;
  const shotProgress = job.shotProgress;
  const currentShot = shotProgress?.shots[index];
  const awaitingKey = shotProgress?.keyPending && shotProgress.keyIndex === index;
  const keyApprovalNotice = shotProgress?.keyPending && shotProgress.keyIndex !== index;
  const working = ['queued', 'running'].includes(job.status);
  const hasLocalDiff = useMemo(
    () => serverScenes.length > 0 && (JSON.stringify(scenes) !== JSON.stringify(serverScenes) ||
      live && JSON.stringify(hostDraft) !== JSON.stringify(job.storyboardText?.hostEvents || [])),
    [scenes, serverScenes, live, hostDraft, job.storyboardText?.hostEvents],
  );

  // Background changes advance the job version without replacing the board.
  useEffect(() => {
    if (!live || !editing || !hasLocalDiff || readOnly) return;
    try {
      localStorage.setItem(draftStorageKey, JSON.stringify({version: job.version, scenes, hostEvents: hostDraft}));
    } catch {}
  }, [job.version, live, editing, hasLocalDiff, readOnly, draftStorageKey, scenes, hostDraft]);

  // Locate offending shot/beat when an explicit submit action fails with a scene error
  const actionErrorLoc = useMemo(() => parseSceneErrorLocation(actionError), [actionError]);
  useEffect(() => {
    if (!actionError || !editing) return;
    if (actionErrorLoc.sceneIndex !== null && actionErrorLoc.sceneIndex < scenes.length) {
      setIndex(actionErrorLoc.sceneIndex);
      if (actionErrorLoc.beatIndex !== null) setActiveCropBeat(actionErrorLoc.beatIndex);
    }
  }, [actionError, actionErrorLoc, editing, scenes.length]);

  const activeErrorMessage = actionError || (alignState === 'error' ? alignError : '');
  const activeErrorLoc = actionError ? actionErrorLoc : (alignState === 'error' ? errorLocation : {sceneIndex: null, beatIndex: null, field: null});
  const errorSceneIdx = activeErrorLoc.sceneIndex;

  const runAlignment = useCallback(async (draftScenes, {jumpOnError = false} = {}) => {
    if (!draftScenes?.length || !editing || job.status !== 'review') return;
    alignAbortRef.current?.abort();
    const controller = new AbortController();
    alignAbortRef.current = controller;
    const seq = ++alignSeqRef.current;
    const targetJobId = job.id;
    const targetVersion = job.version;

    setAlignState('checking');
    setAlignError('');
    setErrorLocation({sceneIndex: null, beatIndex: null, field: null});

    try {
      const response = await fetch(`/api/jobs/${targetJobId}/alignment`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({version: targetVersion, scenes: draftScenes, hostEvents}),
        signal: controller.signal,
      });
      const payload = await response.json().catch(() => ({}));
      if (controller.signal.aborted || seq !== alignSeqRef.current) return;
      if (!response.ok) {
        const message = payload?.error || '分镜对齐检查未通过。';
        const loc = parseSceneErrorLocation(message);
        setAlignment(null);
        setAlignState('error');
        setAlignError(message);
        setErrorLocation(loc);
        if (jumpOnError && loc.sceneIndex !== null && loc.sceneIndex < draftScenes.length) {
          setIndex(loc.sceneIndex);
          if (loc.beatIndex !== null) setActiveCropBeat(loc.beatIndex);
        }
        return;
      }
      if (payload.version !== targetVersion) return;
      setAlignment(payload);
      setAlignState('aligned');
      setAlignError('');
      setErrorLocation({sceneIndex: null, beatIndex: null, field: null});
    } catch (err) {
      if (controller.signal.aborted || seq !== alignSeqRef.current) return;
      setAlignment(null);
      setAlignState('error');
      setAlignError(err.message || '无法连接本机对齐服务。');
      setErrorLocation({sceneIndex: null, beatIndex: null, field: null});
    }
  }, [editing, job.id, job.status, job.version, hostEvents]);

  // Debounced auto-alignment whenever editable scenes change
  useEffect(() => {
    if (!editing || !scenes.length || job.status !== 'review') return undefined;
    setAlignState('dirty');
    const timer = setTimeout(() => {
      runAlignment(scenes, {jumpOnError: false});
    }, 450);
    return () => clearTimeout(timer);
  }, [scenes, editing, job.status, runAlignment]);

  useEffect(() => () => alignAbortRef.current?.abort(), []);

  // Stop audition audio when switching shots or unmounting
  const stopAudition = useCallback(() => {
    stopAtRef.current = null;
    const audio = audioRef.current;
    if (audio && !audio.paused) audio.pause();
    setAuditionPlaying(false);
  }, []);

  useEffect(() => {
    stopAudition();
    setActiveCropBeat(0);
  }, [index, job.id, job.version, stopAudition]);

  useEffect(() => () => stopAudition(), [stopAudition]);

  const playAuditionRange = useCallback((startSeconds, endSeconds) => {
    const audio = audioRef.current;
    if (!audio) return;
    const start = Math.max(0, Number(startSeconds) || 0);
    const end = Math.max(start + 0.05, Number(endSeconds) || start + 1);
    stopAtRef.current = end;
    audio.currentTime = start;
    setAuditionTime(start);
    audio.play().then(() => setAuditionPlaying(true)).catch(() => setAuditionPlaying(false));
  }, []);

  useEffect(() => {
    if (!auditionPlaying) return undefined;
    let raf;
    const tick = () => {
      const audio = audioRef.current;
      if (!audio || audio.paused) {
        setAuditionPlaying(false);
        return;
      }
      setAuditionTime(audio.currentTime);
      if (stopAtRef.current !== null && audio.currentTime >= stopAtRef.current) {
        audio.pause();
        audio.currentTime = stopAtRef.current;
        stopAtRef.current = null;
        setAuditionPlaying(false);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [auditionPlaying]);

  function updateBoard(next, events = hostDraft) {
    alignAbortRef.current?.abort();
    alignSeqRef.current += 1;
    setAlignState('dirty');
    if (!live) setAlignment(null);
    clearActionError?.();
    try {
      localStorage.setItem(draftStorageKey, JSON.stringify({version: job.version, scenes: next, hostEvents: events}));
    } catch {}
    setLocalBoard({scenes: next, hostEvents: events});
  }

  function updateScene(targetIdx, patch) {
    updateBoard(scenes.map((scene, i) => i === targetIdx ? {...scene, ...patch} : scene));
  }

  function restoreServerScenes() {
    if (!serverScenes.length) return;
    alignAbortRef.current?.abort();
    alignSeqRef.current += 1;
    setAlignState('dirty');
    setAlignment(null);
    clearActionError?.();
    try {
      localStorage.removeItem(draftStorageKey);
    } catch {}
    setLocalBoard(null);
  }

  // Key shot selection & sample review phase
  if (['key_setup', 'sample_generating', 'sample_review'].includes(phase) && !job.produceAll && job.storyboardText) {
    return <KeyShotWorkspace job={job} onAction={(action, details) => {
      if (action === 'approve_key_sample' && job.keySample) setIndex(job.keySample.sceneIndex);
      return onAction(action, details);
    }} locked={locked} onSelectShot={setIndex} restyle={!readOnly &&
      <ProjectRestyle {...{job, onAction, actionError}} styleOptions={modelProps.styleOptions} disabled={locked}/>}/>;
  }

  // Generating / non-editing phase
  if ((!editing && phase !== 'text_setup' && !producing) || (producing && !boardScenes.length)) {
    const phaseCopy = {
      text_generating: '正在根据口播设计分镜',
      sample_generating: '正在检查代表镜头的构图与动作…',
      visual_generating: '正在制作全片动画…',
      scene_redo: '正在重新设计指定镜头并校验画面…',
    };
    const stopped = ['paused', 'cancelled'].includes(job.status);
    const planning = phase === 'text_generating';
    const analyzing = planning && job.status === 'running' && !!job.referenceDetail;
    const connectionError = storyboardConnectionError(job);
    const statusTitle = {
      paused: '任务已暂停',
      cancelled: '任务已取消',
      queued: '正在排队',
      failed: planning ? '分镜生成失败' : '当前步骤未完成',
    }[job.status];
    return <section className="wb-workspace wb-working-workspace">
      <div className="wb-working-card">
        <h2>{statusTitle || job.progressText || phaseCopy[phase] || '正在处理分镜…'}</h2>
        {analyzing ? <>
          <p>分析完成后，工作台会参考视频里的文字排版、配色和镜内动作，按本次口播设计分镜。</p>
          <p className="wb-working-detail" role="status">{job.referenceDetail}</p>
        </> : planning && job.status === 'running' && <p>分镜生成后，你可以逐镜查看画面内容，修改后再制作视频。</p>}
        {working && typeof job.progress === 'number' && <div className="wb-working-progress">
          <progress max="100" value={job.progress} aria-label="分镜制作进度"/>
          <span className="wb-mono">{job.progress}%</span>
        </div>}
        {job.status === 'failed' && job.error && <>
          <p className="inline-error" role="alert">{connectionError || job.error}</p>
          {connectionError && <details className="wb-working-error"><summary>技术详情</summary>{job.error}</details>}
        </>}
        {(stopped || job.status === 'failed') && <div className="wb-working-actions">
          {job.status === 'failed' && <button type="button" className="primary" disabled={busy} onClick={() => onAction('retry')}>
            {planning ? '重新生成分镜' : '重试当前步骤'}
          </button>}
          {stopped && job.canResume && <button type="button" className="primary" disabled={busy} onClick={() => onAction('resume')}>继续制作</button>}
          <button type="button" className="secondary" disabled={busy} onClick={() => onAction('return_style')}>
            {planning && !job.storyboardText ? '返回分镜设置' : '返回分镜编辑'}
          </button>
        </div>}
        {actionError && <p className="inline-error" role="alert">{actionError}</p>}
      </div>
    </section>;
  }

  const styleRequest = !visual.stylePresetId && !visual.referenceId && (!job.referenceProfile || job.referenceProfile.automatic)
    ? {autoStyle: true} : visual;
  const reference = visual.referenceId
    ? modelProps.styleOptions?.profiles?.find(item => item.id === visual.referenceId)
    : !styleRequest.autoStyle && !visual.stylePresetId && !job.referenceProfile?.kind ? job.referenceProfile : null;
  const interval = reference?.avgShotSeconds;
  const canMatch = Number.isFinite(interval) && interval > 0;
  const paceKey = JSON.stringify([job.id, job.version, reference?.id, interval]);
  const matchReferencePace = canMatch && paceChoice === paceKey;
  const styleChoice = <>
    <VisualChoice {...modelProps.styleOptions} disabled={locked} value={visual} onChange={choice => {
      setPaceChoice(null);
      setVisual(choice);
    }} saved={job.referenceProfile}/>
    {reference && <small className="wb-muted-copy">默认按本次口播安排切镜，沿用参考画风、构图与镜内动作。</small>}
    {canMatch && <label className="wb-muted-copy">
      <input type="checkbox" checked={matchReferencePace} disabled={locked}
        onChange={event => setPaceChoice(event.target.checked ? paceKey : null)}/>
      本次沿用参考片切镜频率（约 {interval} 秒一镜）
    </label>}
  </>;
  const invalidStyle = missingReference(visual, modelProps.styleOptions?.profiles);

  // Sub-phase 1: Before first storyboard generation (text_setup)
  if (phase === 'text_setup' || scenes.length === 0) {
    return <section className="wb-workspace wb-setup-workspace" aria-labelledby="explainer-setup-title">
      <div className="wb-three-col">
        <aside className="wb-pane wb-pane-left" aria-label="素材与模型">
          <div className="wb-pane-header">
            <span className="wb-pane-title" id="explainer-setup-title">素材与模型</span>
            <button type="button" className="text-button" onClick={modelProps.openSettings}>配置分镜模型</button>
          </div>
          <AssetLibrary job={job} assets={assets} busy={locked} setUploading={setUploading}
            addAsset={asset => setUploaded(items => [...items, asset])}/>
          {uploading && <p className="wb-status-note" role="status">正在上传和检查素材…</p>}
          <div className="wb-form-stack">
            <label className="wb-field">
              <span>分镜模型</span>
              <Select className="workbench-select" classNames={selectClassNames} aria-label="分镜模型"
                value={models.includes(model) ? model : undefined} disabled={locked || !models.length}
                placeholder="请选择模型" options={models.map(id => ({label: id, value: id}))}
                onChange={setModel}/>
            </label>
            {speedChoice}
            <label className="wb-field">
              <span>推理强度</span>
              <Select className="workbench-select" classNames={selectClassNames} aria-label="推理强度"
                value={effort} disabled={locked} options={effortOptions} onChange={setEffort}/>
            </label>
          </div>
        </aside>

        <div className="wb-pane wb-pane-center">
          <div className="wb-pane-header">
            <span className="wb-pane-title">{live ? '已确认的讲述内容' : '已确认口播'}</span>
          </div>
          {live ? <div className="wb-script-readonly">
            {transcript ? transcript.segments.map(item => item.text).join('\n') : transcriptError || <SkeletonLines rows={5} label="正在读取已确认的讲述内容…"/>}
          </div> : <div className="wb-script-readonly">{job.approvedNarration || job.draft?.narration || '暂无口播内容'}</div>}
        </div>

        <aside className="wb-pane wb-pane-right">
          <div className="wb-pane-header">
            <span className="wb-pane-title">分镜设置</span>
          </div>
          {styleChoice}
          <small className="wb-muted-copy">Vibe Motion · 程序化矢量绘图 + 参数化动画</small>
          {hostOptions}
          <label className="wb-field">
            <span>{live ? '想用动画强调什么？（可选）' : '画面要求（可选）'}</span>
            <textarea rows={5} maxLength={500} disabled={locked} value={feedback}
              placeholder={live ? '例如，讲到利率变化时，用折线图展示趋势，保留右下角的讲述人。' : '第三镜使用上传的截图'}
              onChange={event => setFeedback(event.target.value)}/>
          </label>
        </aside>
      </div>

      <footer className="wb-bottom-bar">
        <div className="wb-bottom-meta">
          {actionError && <span className="inline-error" role="alert">{actionError}</span>}
        </div>
        <div className="wb-bottom-actions">
          <button type="button" className="primary" disabled={locked || invalidStyle || !models.includes(model) || direction.length > 500}
            onClick={() => onAction('generate_storyboard_text', {model, reasoningEffort: effort, fastStoryboard, matchReferencePace, feedback: direction, ...styleRequest})}>
            {live ? '生成动画分镜' : '生成首版分镜'}
          </button>
        </div>
      </footer>
    </section>;
  }

  // Sub-phase 2: Interactive Shot-by-Shot Storyboard Editor (text_review)
  const selectedScene = boardScenes[index] || boardScenes[0];
  const currentScene = producing ? {...selectedScene, ...currentShot?.edits} : selectedScene;
  const directed = !!currentScene.direction;
  const missingAssetIndex = boardScenes.findIndex(scene => scene.direction?.needs?.length);
  const isEvidence = currentScene.shotType === 'evidence';
  const originals = assets;
  const selectedAsset = originals.find(item => item.id === currentScene.assetId);
  const embedded = currentScene.direction?.assetIds || [];
  const canUseOriginal = embedded.length === 0 ||
    (embedded.length === 1 && originals.some(asset => asset.id === embedded[0]));
  const alignedScenes = alignState === 'aligned' && alignment?.version === job.version ? alignment.scenes : null;
  const alignedShot = alignedScenes?.[index] || null;
  const hostScene = alignment?.version === job.version ? alignment.scenes[index] : null;

  const setBeat = (beatIdx, patch) => {
    updateScene(index, {
      beats: currentScene.beats.map((beat, i) => i === beatIdx ? {...beat, ...patch} : beat),
    });
  };

  return <section className="wb-workspace wb-board-workspace" aria-labelledby="explainer-board">
    <audio ref={audioRef} preload="metadata" src={liveMediaProps(job).narrationUrl} className="sr-only"/>

    <div className="wb-three-col">
      {/* Shot list and asset library */}
      <aside className="wb-pane wb-pane-left" aria-label="分镜列表">
        <div className="wb-pane-header">
          <span className="wb-pane-title" id="explainer-board">分镜列表</span>
          <span className="wb-mono wb-muted">{producing ? `${job.savedShots?.count ?? 0}/${boardScenes.length} 镜已保存` : `${boardScenes.length} 镜`}</span>
        </div>

        <div className="wb-film-style">
          <strong>Vibe Motion</strong>
          <span>{job.referenceProfile?.id && !job.referenceProfile.kind ? '全片参考风格' : '全片风格'} · {job.referenceProfile?.name || '跟随创意'}</span>
        </div>
        {alignedScenes && alignment.budget && !producing && <div className="wb-film-style">
          <strong>{job.fastStoryboard ? '快速' : '精细'} · 预计绘制 {alignment.budget.drawings} 镜</strong>
          <span>建议约 {alignment.budget.target} 镜 · {alignment.budget.evidence} 镜使用原素材</span>
          {alignment.budget.short.length > 0 && <span>第 {alignment.budget.short.join('、')} 镜不足 3 秒，可检查是否合并。</span>}
          {alignedScenes.length > alignment.budget.limit && <span>切镜较密，请检查是否符合预期节奏。</span>}
        </div>}
        <nav className="wb-rail-list" aria-label="镜头切换">
          {boardScenes.map((scene, i) => {
            const aligned = alignedScenes?.[i];
            const hasErr = errorSceneIdx === i;
            const shot = shotProgress?.shots[i];
            const [tone, label] = shotStatus(shot, shotProgress?.keyPending && shotProgress.keyIndex === i);
            const timing = job.storyboardText?.timing?.[i];
            return <button key={i} type="button"
              className={`wb-rail-item${index === i ? ' is-active' : ''}${hasErr ? ' is-error' : ''}`}
              aria-pressed={index === i}
              onClick={() => setIndex(i)}>
              <div className="wb-rail-item-top">
                <span className="wb-shot-num wb-mono">{String(i + 1).padStart(2, '0')}</span>
                <span className="wb-mono wb-rail-tc">
                  {producing ? (timing ? formatShortSeconds(timing.start) : '')
                    : aligned ? formatShortSeconds(aligned.startSeconds) : hasErr ? '有误' : '待核对'}
                </span>
                {producing ? <span className={`wb-shot-state is-${tone}`}>{label}</span> : <span className={`wb-type-tag is-${scene.shotType}`}>
                  {scene.shotType === 'evidence' ? '素材' : '动画'}
                </span>}
              </div>
              <strong className="wb-rail-title">{shot?.edits?.title || scene.title || `第 ${i + 1} 镜`}</strong>
              <span className="wb-rail-sub wb-mono">
                {aligned ? `${aligned.duration.toFixed(1)}s · ${scene.beats.length} 拍` : `${scene.beats.length} 拍`}
                {scene.direction?.needs?.length > 0 && <strong className="inline-error"> · 待补素材</strong>}
              </span>
            </button>;
          })}
        </nav>

        {!producing && <div className="wb-left-footer">
          <AssetLibrary job={job} assets={assets} busy={locked} setUploading={setUploading}
            addAsset={asset => setUploaded(items => [...items, asset])}/>
          {uploading && <p className="wb-status-note" role="status">正在上传素材…</p>}
        </div>}
      </aside>

      {/* Center pane (flex): Spoken audition, alignment error, beats / crop editor */}
      <div className="wb-pane wb-pane-center wb-board-center">
        {producing && <section className="wb-audition-panel wb-shot-preview-panel" aria-label="本镜画面预览">
          <div className="wb-section-bar">
            <h3>第 {index + 1} 镜 · {currentScene.title}</h3>
            {currentShot?.preview && (currentShot.active || currentShot.queued || currentShot.error) &&
              <small className="wb-muted">当前播放已保存的版本</small>}
          </div>
          {currentShot?.preview ? <ShotPreview key={index} job={job} index={index} version={currentShot.preview}/>
            : !shotProgress && job.keySample?.sceneIndex === index
              ? <p className="wb-muted-copy">正在准备预览…</p>
              : <p className="wb-muted-copy">暂无预览</p>}
          {!currentShot?.preview && <p className="wb-audition-spoken">切镜原话：「{currentScene.anchor}」</p>}
          <ol className="wb-plain-beats">
            {currentScene.beats.map((beat, i) => <li key={i}>
              <strong>{beat.label}</strong>{beat.value && <span> · {beat.value}</span>}
              <small>原话：「{beat.cue}」</small>
            </li>)}
          </ol>
        </section>}
        {!producing && <>{activeErrorMessage && <div className="wb-align-alert" role="alert">
          <div className="wb-align-alert-copy">
            <strong>{actionError ? '分镜提交未通过（草稿已保留）' : '分镜校验未通过（草稿已保留）'}</strong>
            <span>{activeErrorMessage}</span>
          </div>
          {errorSceneIdx !== null && errorSceneIdx < scenes.length && <button type="button" className="secondary wb-btn-sm"
            onClick={() => {
              setIndex(errorSceneIdx);
              if (activeErrorLoc.beatIndex !== null) setActiveCropBeat(activeErrorLoc.beatIndex);
            }}>
            {errorSceneIdx === index
              ? (activeErrorLoc.beatIndex !== null ? `已定位第 ${errorSceneIdx + 1} 镜 · 第 ${activeErrorLoc.beatIndex + 1} 拍` : `已定位第 ${errorSceneIdx + 1} 镜`)
              : `定位到第 ${errorSceneIdx + 1} 镜${activeErrorLoc.beatIndex !== null ? ` · 第 ${activeErrorLoc.beatIndex + 1} 拍` : ''}`}
          </button>}
        </div>}

        {(live || directed) && !producing && <div className="wb-live-actions">
          <button className="secondary" disabled={locked || (!directed && scenes.length >= 10)} onClick={() => {
            const added = {shotType: 'mechanism', anchor: '', title: '', takeaway: '',
              ...(directed && {direction:newDirection()}),
              beats: [{cue: '', label: '', value: ''}]};
            updateBoard([...scenes, added]);
            setIndex(scenes.length);
          }}>添加镜头</button>
          {index > 0 && <button className="text-button" disabled={locked} onClick={() => {
            const remaining = scenes.filter((_, i) => i !== index);
            const events = hostDraft.filter(event => event.id !== `scene-${index}` && event.beatRef?.[0] !== index).map(event => {
              if (event.beatRef?.[0] > index) return {...event, beatRef: [event.beatRef[0] - 1, event.beatRef[1]]};
              const boundary = /^scene-(\d+)$/.exec(event.id);
              return boundary && Number(boundary[1]) > index ? {...event, id: `scene-${Number(boundary[1]) - 1}`} : event;
            });
            updateBoard(remaining, events);
            setIndex(index - 1);
          }}>移除本镜</button>}
        </div>}

        {/* Audition Bar + Current Shot Spoken Narration */}
        <div className="wb-audition-panel">
          <div className="wb-audition-head">
            <div className="wb-audition-title">
              <span className="wb-shot-num wb-mono">第 {index + 1} 镜</span>
              <strong>本镜口播与试听</strong>
              {alignedShot && <span className="wb-mono wb-muted">
                {formatShortSeconds(alignedShot.startSeconds)} – {formatShortSeconds(alignedShot.endSeconds)}
                {' '}({alignedShot.duration.toFixed(1)}s · 帧 {alignedShot.start}–{alignedShot.end})
              </span>}
            </div>
            <div className="wb-audition-controls">
              {auditionPlaying
                ? <button type="button" className="secondary wb-btn-sm" onClick={stopAudition}>停止试听</button>
                : <button type="button" className="primary wb-btn-sm" disabled={!alignedShot}
                    onClick={() => alignedShot && playAuditionRange(alignedShot.startSeconds, alignedShot.endSeconds)}>
                    试听本镜原声
                  </button>}
            </div>
          </div>

          <p className="wb-audition-spoken">
            {alignedShot ? alignedShot.spoken : `切镜起点：「${currentScene.anchor}」`}
          </p>

          {alignedShot && alignedShot.beats?.length > 0 && <div className="wb-beat-cue-bar">
            <span className="wb-field-label">按拍点试听</span>
            <div className="wb-cue-chips">
              {alignedShot.beats.map((beat, bIdx) => <button key={bIdx} type="button" className="wb-cue-chip"
                onClick={() => playAuditionRange(beat.seconds, alignedShot.endSeconds)}>
                <span className="wb-mono">{formatShortSeconds(beat.seconds)}</span>
                <span>{beat.cue}</span>
              </button>)}
            </div>
          </div>}

          {auditionPlaying && alignedShot && <div className="wb-audition-meter">
            <div className="wb-audition-bar-fill" style={{
              width: `${Math.max(0, Math.min(100, ((auditionTime - alignedShot.startSeconds) / Math.max(0.05, alignedShot.duration)) * 100))}%`,
            }}/>
          </div>}

          <details className="wb-full-narration-ref">
            <summary>{live ? '完整实录' : '完整口播稿'}</summary>
            <p className="explainer-narration">{live ? transcript?.segments.map(segment => segment.text).join('\n') : job.approvedNarration || ''}</p>
          </details>
        </div>

        <ShotDirection scene={currentScene} assets={assets} first={index === 0} disabled={locked}
          onChange={readOnly ? undefined : direction => updateScene(index, {direction, visualAction:direction.action})}/>

        {/* Evidence Crop Canvas (when evidence shot has selected asset) */}
        {isEvidence && selectedAsset && <div className="wb-canvas-section">
          <div className="wb-canvas-head">
            <strong>素材框选 · {selectedAsset.name}</strong>
            <div className="wb-beat-tabs">
              {currentScene.beats.map((beat, bIdx) => <button key={bIdx} type="button"
                className={`wb-tab-pill${activeCropBeat === bIdx ? ' is-active' : ''}`}
                onClick={() => setActiveCropBeat(bIdx)}>
                第 {bIdx + 1} 拍 · {beat.label || '未命名'}
              </button>)}
            </div>
          </div>
          {currentScene.beats[activeCropBeat] && <CropEditor
            key={`${selectedAsset.id}:${activeCropBeat}`}
            url={assetBase(job) + selectedAsset.file}
            asset={selectedAsset}
            value={currentScene.beats[activeCropBeat].rect}
            trim={currentScene.trim || 0}
            disabled={locked}
            onChange={rect => setBeat(activeCropBeat, {rect})}
          />}
        </div>}

        {/* Beats sequence editor */}
        <div className="wb-beats-section">
          <div className="wb-section-bar">
            <h3>{isEvidence ? '口播标注拍点' : '动作拍点'} <small>{currentScene.beats.length}{!directed && ' / 4'} 拍</small></h3>
            {(directed || currentScene.beats.length < 4) && <button type="button" className="secondary wb-btn-sm" disabled={locked}
              onClick={() => updateScene(index, {
                beats: [...currentScene.beats, isEvidence
                  ? {cue: '', label: '', rect: blankRect}
                  : {cue: '', label: '', value: ''}],
              })}>添加一拍</button>}
          </div>

          <div className="wb-beats-grid">
            {currentScene.beats.map((beat, bIdx) => {
              const alignedBeat = alignedShot?.beats?.[bIdx];
              const isBeatErr = errorSceneIdx === index && activeErrorLoc.beatIndex === bIdx;
              const isCueErr = isBeatErr && activeErrorLoc.field === 'cue';
              const isLabelErr = isBeatErr && activeErrorLoc.field === 'label';
              const isValueErr = isBeatErr && activeErrorLoc.field === 'value';
              return <div key={bIdx} className={`wb-beat-card${isBeatErr ? ' is-beat-error' : ''}`}>
                <div className="wb-beat-card-head">
                  <span className="wb-shot-num wb-mono">拍 {bIdx + 1}</span>
                  {alignedBeat && <button type="button" className="wb-time-jump wb-mono"
                    onClick={() => playAuditionRange(alignedBeat.seconds, alignedShot.endSeconds)}>
                    试听 {formatShortSeconds(alignedBeat.seconds)} · 第 {alignedBeat.frame} 帧
                  </button>}
                  <div className="wb-beat-head-actions">
                    {isEvidence && selectedAsset && <button type="button" className="text-button"
                      onClick={() => setActiveCropBeat(bIdx)}>
                      {activeCropBeat === bIdx ? '当前框选中' : '框选此拍'}
                    </button>}
                    {currentScene.beats.length > 1 && <button type="button" className="text-button" disabled={locked}
                      onClick={() => {
                        setActiveCropBeat(0);
                        const next = scenes.map((scene, i) => i === index ?
                          {...scene, beats: scene.beats.filter((_, j) => j !== bIdx)} : scene);
                        updateBoard(next, hostDraft.flatMap(event => {
                          if (event.beatRef?.[0] !== index) return [event];
                          const n = event.beatRef[1];
                          return n === bIdx ? [] : [{...event, beatRef: [index, n > bIdx ? n - 1 : n]}];
                        }));
                      }}>移除</button>}
                  </div>
                </div>

                <label className={`wb-field${isCueErr ? ' is-field-error' : ''}`}>
                  <span>动作词锚（口播原话）</span>
                  <textarea rows={2} value={beat.cue} disabled={locked}
                    onChange={event => setBeat(bIdx, {cue: event.target.value})}/>
                </label>
                <label className={`wb-field${isLabelErr ? ' is-field-error' : ''}`}>
                  <span>{isEvidence ? '标注文字' : '状态 / 对象名'}</span>
                  <textarea rows={1} value={beat.label} disabled={locked}
                    onChange={event => setBeat(bIdx, {label: event.target.value})}/>
                </label>

                {!isEvidence && <label className={`wb-field${isValueErr ? ' is-field-error' : ''}`}>
                  <span>画面展示内容</span>
                  <textarea rows={2} value={beat.value || ''} disabled={locked}
                    onChange={event => setBeat(bIdx, {value: event.target.value})}/>
                </label>}
              </div>;
            })}
          </div>
        </div>
        </>}
      </div>

      {/* Shot inspector */}
      <aside className="wb-pane wb-pane-right" aria-label="本镜检查器">
        <div className="wb-pane-header">
          <span className="wb-pane-title">第 {index + 1} 镜属性</span>
          <span className="wb-pill">{job.scenario.shotTypes[currentScene.shotType]}</span>
        </div>

        {editing && job.referenceProfile?.automatic && <details className="wb-inspector-secondary">
          <summary>{job.referenceProfile.kind === 'original' ? 'AI 原创' : 'AI 自动搭配'} · {job.referenceProfile.name}</summary>
          <div className="wb-secondary-body wb-muted-copy">{job.referenceProfile.reason}</div>
        </details>}
        {editing && !readOnly && <CharacterReplacement {...{scenes, updateBoard, locked, setIndex}}/>}
        {live && editing && !readOnly && <HostBackground job={job} onAction={onAction} disabled={locked}/>}
        {producing ? <>
          <ShotDirection scene={currentScene} assets={assets}/>
          {actionError && <p className="inline-error" role="alert">{actionError}</p>}
          {keyApprovalNotice && <button type="button" className="text-button" onClick={() => setIndex(shotProgress.keyIndex)}>
            前往确认第 {shotProgress.keyIndex + 1} 镜
          </button>}
          <ShotRevision key={`${index}:${currentShot?.preview ?? ''}`} index={index} scene={currentScene}
            shot={currentShot} keyPending={awaitingKey} batchId={shotProgress?.id}
            busy={busy || readOnly || job.pauseRequested || job.cancelRequested} onAction={onAction}/>
        </> : <><div className="wb-form-stack">
          <label className={`wb-field${errorSceneIdx === index && activeErrorLoc.field === 'anchor' ? ' is-field-error' : ''}`}>
            <span>切镜词锚（须在本镜开头逐字匹配）</span>
            <textarea rows={1} value={currentScene.anchor} disabled={locked}
              onChange={event => updateScene(index, {anchor: event.target.value})}/>
          </label>

          {(isEvidence || originals.length > 0) && <label className={`wb-field${errorSceneIdx === index && activeErrorLoc.field === 'shotType' ? ' is-field-error' : ''}`}>
            <span>镜头类型</span>
            <Select className="workbench-select" classNames={selectClassNames} aria-label="镜头类型"
              value={currentScene.shotType} disabled={locked}
              options={Object.entries(job.scenario.shotTypes).map(([value, label]) => ({
                value, label, disabled: value === 'evidence' && !canUseOriginal,
              }))}
              onChange={shotType => {
                setActiveCropBeat(0);
                updateScene(index, {
                  shotType,
                  ...(directed && shotType === 'evidence' && currentScene.direction.assetIds?.length === 1 &&
                    {assetId:currentScene.direction.assetIds[0], trim:0}),
                  beats: currentScene.beats.map(beat => shotType === 'evidence'
                    ? {...beat, rect: beat.rect || blankRect}
                    : {...beat, value: beat.value || ''}),
                });
              }}/>
          </label>}

          <label className={`wb-field${errorSceneIdx === index && activeErrorLoc.field === 'title' ? ' is-field-error' : ''}`}>
            <span>主画面标题</span>
            <textarea rows={1} value={currentScene.title} disabled={locked}
              onChange={event => updateScene(index, {title: event.target.value})}/>
          </label>

          <label className={`wb-field${errorSceneIdx === index && activeErrorLoc.field === 'takeaway' ? ' is-field-error' : ''}`}>
            <span>本镜结论</span>
            <textarea rows={2} value={currentScene.takeaway} disabled={locked}
              onChange={event => updateScene(index, {takeaway: event.target.value})}/>
          </label>

          {!directed && <label className={`wb-field${errorSceneIdx === index && activeErrorLoc.field === 'visualAction' ? ' is-field-error' : ''}`}>
            <span>主体动作</span>
            <textarea rows={3} value={currentScene.visualAction || ''} disabled={locked}
              placeholder="例如：文档卡片从档案架抽出，滑入检索槽并高亮限额条文"
              onChange={event => updateScene(index, {visualAction: event.target.value})}/>
          </label>}

          <label className={`wb-field${errorSceneIdx === index && activeErrorLoc.field === 'camera' ? ' is-field-error' : ''}`}>
            <span>机位与景别</span>
            <textarea rows={2} value={currentScene.camera || ''} disabled={locked}
              placeholder="例如：俯拍交代结构，切特写定格在限额数字"
              onChange={event => updateScene(index, {camera: event.target.value})}/>
          </label>

          {isEvidence && <>
            <label className={`wb-field${errorSceneIdx === index && activeErrorLoc.field === 'assetId' ? ' is-field-error' : ''}`}>
              <span>引用真实素材</span>
              <Select className="workbench-select" classNames={selectClassNames} aria-label="引用素材"
                value={currentScene.assetId || undefined} disabled={locked} allowClear placeholder="请选择已上传的素材"
                options={originals.map(item => ({value: item.id, label: item.name}))}
                onChange={assetId => updateScene(index, {assetId: assetId || '', trim: 0,
                  ...(directed && {direction:{...currentScene.direction, assetIds:assetId ? [assetId] : []}})})}/>
            </label>
            {selectedAsset?.kind === 'video' && <label className={`wb-field${errorSceneIdx === index && activeErrorLoc.field === 'trim' ? ' is-field-error' : ''}`}>
              <span>录屏起播秒数</span>
              <input type="number" step=".1" min={0} max={Math.max(0, (selectedAsset.duration || 0) - 0.1)}
                value={currentScene.trim || 0} disabled={locked}
                onChange={event => updateScene(index, {trim: Number(event.target.value)})}/>
            </label>}
          </>}
        </div>

        {live && <HostEvents events={hostEvents} aligned={alignment?.hostEvents} issues={alignment?.hostLayoutIssues}
          words={words} selected={index} anchor={currentScene.anchor} beats={alignedShot?.beats || currentScene.beats}
          start={hostScene?.start} end={hostScene?.end}
          locked={locked} onChange={events => updateBoard(scenes, events)} media={job.recording?.media}/>}
        <details className="wb-inspector-secondary">
          <summary>重做全部分镜</summary>
          <div className="wb-secondary-body wb-form-stack">
            {styleChoice}
            <button type="button" className="text-button" onClick={modelProps.openSettings}>配置分镜模型</button>
            <label className="wb-field">
              <span>分镜模型</span>
              <Select className="workbench-select" classNames={selectClassNames} aria-label="分镜模型"
                value={models.includes(model) ? model : undefined} disabled={locked || !models.length}
                placeholder="请选择模型" options={models.map(id => ({label: id, value: id}))}
                onChange={setModel}/>
            </label>
            {speedChoice}
            <label className="wb-field">
              <span>推理强度</span>
              <Select className="workbench-select" classNames={selectClassNames} aria-label="推理强度"
                value={effort} disabled={locked} options={effortOptions} onChange={setEffort}/>
            </label>
            {hostOptions}
            <label className="wb-field">
              <span>重做意见（可选）</span>
              <textarea rows={2} maxLength={500} value={feedback} disabled={locked}
                onChange={event => setFeedback(event.target.value)}/>
            </label>
            <button type="button" className="secondary wb-full-btn" disabled={locked || invalidStyle || !models.includes(model) || direction.length > 500}
              onClick={() => onAction('generate_storyboard_text', {model, reasoningEffort: effort, fastStoryboard, matchReferencePace, feedback: direction, scenes, hostEvents, ...styleRequest})}>
              重做全部分镜
            </button>
          </div>
        </details>
        </>}
      </aside>
    </div>

    {/* Bottom bar: Alignment status + Check Alignment + Confirm Storyboard */}
    <footer className="wb-bottom-bar">
      <div className="wb-bottom-meta">
        {producing ? <>
          {job.status === 'running' && !shotProgress?.audit &&
            <span>正在处理 {Object.values(shotProgress?.shots || {}).filter(shot => shot.active).length} 镜</span>}
          {shotProgress?.audit && <span role="status">正在检查全片画面与字幕</span>}
          {shotProgress?.keyPending && <span>新版关键镜待确认</span>}
        </> : <>
        {alignState === 'aligned' && alignment && <span className="wb-align-pill is-ok">
          已对齐 · {alignment.scenes.length} 镜 · {formatDurationLabel(alignment.duration)} ({alignment.frames} 帧 @ {alignment.fps}fps)
        </span>}
        {alignState === 'checking' && <span className="wb-align-pill is-checking" role="status">正在核对口播与词戳对齐…</span>}
        {alignState === 'dirty' && <span className="wb-align-pill is-dirty">草稿已改动，待核对对齐</span>}
        {missingAssetIndex >= 0 && <button type="button" className="text-button" onClick={() => setIndex(missingAssetIndex)}>
          第 {missingAssetIndex + 1} 镜待补素材
        </button>}
        {alignState === 'error' && <span className="wb-align-pill is-error">
          校验未通过{errorSceneIdx !== null ? ` · 第 ${errorSceneIdx + 1} 镜${activeErrorLoc.beatIndex !== null ? ` · 第 ${activeErrorLoc.beatIndex + 1} 拍` : ''}` : ''}
        </span>}
        {hasLocalDiff && <span className="wb-draft-note">
          本机有未提交草稿
          <button type="button" className="text-button" disabled={locked} onClick={restoreServerScenes}>还原已保存分镜</button>
        </span>}
        </>}
      </div>
      <div className="wb-bottom-actions">
        {producing ? <>
          <button type="button" className="secondary" onClick={modelProps.openSettings}>分镜设置</button>
          {job.status === 'failed' && <button type="button" className="secondary" disabled={busy}
            onClick={() => onAction('return_style')}>返回分镜编辑</button>}
        </> : <>
        {alignState === 'error' && <button type="button" className="secondary" disabled={locked}
          onClick={() => runAlignment(scenes, {jumpOnError: true})}>
          重新检查对齐
        </button>}
        <button type="button" className="secondary" disabled={locked || alignState !== 'aligned' || missingAssetIndex >= 0}
          onClick={() => onAction('approve_storyboard_text', {hostEvents, scenes})}>先看关键镜头</button>
        <button type="button" className="primary" disabled={locked || alignState !== 'aligned' || missingAssetIndex >= 0}
          onClick={() => onAction('approve_storyboard_text', {hostEvents, scenes, produceAll:true})}>
          确认分镜，制作全片
        </button>
        </>}
      </div>
    </footer>
  </section>;
}
