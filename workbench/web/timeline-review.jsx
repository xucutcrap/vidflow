import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Select} from 'antd';
import {Player} from '@remotion/player';
import {compositionLabels, compositionPatch, hostLabel} from './host-events';
import {HostEditingFilm} from './host-canvas';
import {Film} from '../video/film';
import {hostIntent, reviewHostLayout} from '../video/host-layout.mjs';
import {BackgroundPicker, HostBackground} from './host-background';
import {backgroundLabels, backgroundMode, gestureLabels} from '../video/host-effects';
import {currentScenarioVisuals} from '../video/replica';
import {initialStyle, StylePicker} from './styles';
import {ProjectRestyle} from './video-styles';
import {ShotDirection, StyleReview} from './shot-direction';
import {ModelSettingsLink} from './ui';
import {
  captionIndexAtFrame,
  captionToLocalFrames,
  clampFrame,
  formatDurationLabel,
  formatShortSeconds,
  formatTimecode,
  frameToPercent,
  loopWrapTarget,
  maxFrameOf,
  rangeToPercent,
  ratioToFrame,
  sceneIndexAtFrame,
  shouldHandleTimelineKey,
} from './timeline-math.mjs';

function buildTicks(totalFrames, fps) {
  const duration = totalFrames / fps;
  if (duration <= 0) return [0];
  const step = duration <= 12 ? 2 : duration <= 35 ? 5 : duration <= 90 ? 10 : 15;
  const ticks = [];
  for (let sec = 0; sec <= duration + 0.01; sec += step) {
    ticks.push(Math.min(duration, sec));
  }
  return ticks;
}

export function TimelineReview({job, busy, onAction, onRewind, styleOptions, actionError, storyboardModel,
  openStoryboardSettings, readOnly = false}) {
  const timeline = job.timeline;
  const media = `/api/jobs/${job.id}/`;
  const assetBaseUrl = `/api/jobs/${job.id}/evidence/`;
  const scenes = timeline?.scenes || [];
  const captions = timeline?.captions || [];
  const fps = timeline?.fps || 30;
  const totalFrames = Math.max(1, timeline?.frames || 1);
  const maxFrame = maxFrameOf(totalFrames);
  const audioStart = timeline?.audioStart || 0;

  const commercial = timeline?.cinemaVersion === 1;
  const explainer = !!job.scenario;
  const live = job.productionMode === 'live_host';
  const replica = Boolean(job.referenceProfile || job.scenario?.id === 'reference-replica');
  const current = currentScenarioVisuals(job, timeline);
  const playbackVersion = live ? null : job.version;
  const watchable = !explainer || current || job.status === 'completed';
  const width = timeline?.width || 1080;
  const height = timeline?.height || 1920;
  const keySample = job.keySample;
  const keySampleIndex = explainer && typeof keySample?.sceneIndex === 'number' ? keySample.sceneIndex : null;
  const keyMatches = explainer && current && keySampleIndex !== null;
  const ready = commercial || (explainer && current) || job.status === 'completed';

  const [playerInstance, setPlayerInstance] = useState(null);
  const [currentFrame, setCurrentFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loopShot, setLoopShot] = useState(false);
  const [loopIndex, setLoopIndex] = useState(0);
  const [sceneFeedback, setSceneFeedback] = useState({});
  const [boardFeedback, setBoardFeedback] = useState('');
  const [style, setStyle] = useState(() => job.visualStyleSelection ? {...initialStyle, ...job.visualStyleSelection} : initialStyle);
  const [secondaryMode, setSecondaryMode] = useState(null);
  const [scrubbing, setScrubbing] = useState(false);
  const [editingHost, setEditingHost] = useState(false);
  const [savingHost, setSavingHost] = useState(false);
  const [hostDraft, setHostDraft] = useState(null);
  const draftEvents = hostDraft?.version === job.version ? hostDraft.events : null;
  const backgroundDraft = draftEvents && hostDraft.background;
  const hostLayout = useMemo(() => draftEvents && timeline ?
    reviewHostLayout({...timeline, hostEvents: draftEvents}) : null, [draftEvents, timeline]);
  const hostEvents = (hostLayout?.events || timeline?.hostEvents || [])
    .filter(event => event.mode === 'pip' || event.mode === 'hidden');
  const hostIssues = hostLayout?.issues || timeline?.hostLayoutIssues || [];
  const hostEditable = live && current && !readOnly && job.status === 'review';
  const activeHost = hostEvents.findLast(event => event.frame <= currentFrame + audioStart);

  const trackRef = useRef(null);
  const dragStateRef = useRef(null);
  const loopStateRef = useRef({loopShot: false, loopIndex: 0, playing: false});
  const scenesRef = useRef(scenes);

  useEffect(() => {
    scenesRef.current = scenes;
  }, [scenes]);

  const activeSceneIndex = Math.max(0, sceneIndexAtFrame(scenes, currentFrame));
  const activeScene = scenes[activeSceneIndex] || null;
  const shotStart = activeScene?.start;
  const hostAtShotStart = hostEvents.findLast(event => event.frame <= shotStart);
  const canSplitHost = hostAtShotStart?.mode === 'pip' && hostAtShotStart.frame < shotStart &&
    hostAtShotStart.endFrame <= shotStart;
  const batchPreview = job.shotProgress?.shots[activeSceneIndex]?.preview;
  const canRedoFromTimeline = !batchPreview || activeScene?.shotType !== 'evidence';
  const activeCaptionIndex = captionIndexAtFrame(captions, currentFrame, fps, audioStart);
  const activeCaption = activeCaptionIndex >= 0 ? captions[activeCaptionIndex] : null;

  useEffect(() => {
    loopStateRef.current = {loopShot, loopIndex, playing};
  }, [loopShot, loopIndex, playing]);

  // Reset frame when switching jobs or timeline version
  useEffect(() => {
    setCurrentFrame(0);
    setPlaying(false);
    setLoopIndex(0);
  }, [job.id, playbackVersion]);

  // Keep inputProps referentially stable across frame updates so Player never remounts
  const narrationUrl = live ? job.recording?.media?.audioUrl : commercial || explainer ? `${media}narration.wav` : undefined;
  const hostUrl = live ? job.recording?.media?.videoUrl : undefined;
  const patchHost = useCallback((id, patch) => {
    setHostDraft(previous => {
      const events = previous?.version === job.version ? previous.events : timeline.hostEvents;
      return {version: job.version, background: previous?.version === job.version ? previous.background : null,
        events: events.map(event => event.id === id ? {...event, autoLayout: undefined, dip: undefined, ...patch} : event)};
    });
  }, [job.version, timeline]);
  const onHostTransform = useCallback((id, patch) => patchHost(id, {...patch, composition: 'inset', mode: 'pip', locked: true}), [patchHost]);
  const hostEditor = useMemo(() => ({enabled: hostEditable && editingHost && !busy, playing, onChange: onHostTransform}),
    [hostEditable, editingHost, busy, playing, onHostTransform]);
  const displayTimeline = useMemo(() => hostLayout ? {...timeline, hostEvents: hostLayout.events,
    ...(backgroundDraft && {hostEffects: {...timeline.hostEffects, ...backgroundDraft}})} : timeline,
    [hostLayout, timeline, backgroundDraft]);
  const playerInputProps = useMemo(() => ({
    project: displayTimeline,
    frames: totalFrames,
    narrationUrl, hostUrl,
    assetBase: assetBaseUrl,
    ...(live && {editor: hostEditor}),
  }), [displayTimeline, totalFrames, narrationUrl, assetBaseUrl, hostUrl, live, hostEditor]);

  // Bind Player native events with full cleanup on unmount
  useEffect(() => {
    if (!playerInstance) return undefined;
    const onFrame = event => {
      const next = clampFrame(event?.detail?.frame ?? 0, totalFrames);
      setCurrentFrame(next);
      const {loopShot: isLooping, loopIndex: targetIndex, playing: isPlaying} = loopStateRef.current;
      const targetScene = scenesRef.current[targetIndex];
      const wrap = loopWrapTarget(next, targetScene, isLooping, isPlaying);
      if (wrap !== null && wrap !== next) {
        playerInstance.seekTo(wrap);
      }
    };
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onEnded = () => {
      setPlaying(false);
      const {loopShot: isLooping, loopIndex: targetIndex} = loopStateRef.current;
      const targetScene = scenesRef.current[targetIndex];
      if (isLooping && targetScene) {
        playerInstance.seekTo(targetScene.start);
        playerInstance.play();
      }
    };
    const onSeeked = event => {
      const next = clampFrame(event?.detail?.frame ?? playerInstance.getCurrentFrame?.() ?? 0, totalFrames);
      setCurrentFrame(next);
    };

    playerInstance.addEventListener('frameupdate', onFrame);
    playerInstance.addEventListener('play', onPlay);
    playerInstance.addEventListener('pause', onPause);
    playerInstance.addEventListener('ended', onEnded);
    playerInstance.addEventListener('seeked', onSeeked);
    return () => {
      playerInstance.removeEventListener('frameupdate', onFrame);
      playerInstance.removeEventListener('play', onPlay);
      playerInstance.removeEventListener('pause', onPause);
      playerInstance.removeEventListener('ended', onEnded);
      playerInstance.removeEventListener('seeked', onSeeked);
    };
  }, [playerInstance, totalFrames]);

  const seekTo = useCallback((frame, syncLoopScene = false) => {
    const clamped = clampFrame(frame, totalFrames);
    if (syncLoopScene) {
      const nextIdx = Math.max(0, sceneIndexAtFrame(scenesRef.current, clamped));
      setLoopIndex(nextIdx);
    }
    setCurrentFrame(clamped);
    playerInstance?.seekTo(clamped);
  }, [playerInstance, totalFrames]);

  function splitHostAtShot() {
    const event = {...hostIntent(hostAtShotStart), beatRef: undefined, id: `scene-${activeSceneIndex}`, cue: activeScene.anchor, wordId: null,
      frameOffset: 0, durationFrames: 0, transition: 'cut', frame: shotStart, endFrame: shotStart, reason: ''};
    setHostDraft({version: job.version, background: backgroundDraft, events: [...hostEvents, event].sort((a, b) => a.frame - b.frame)});
    playerInstance?.pause();
    seekTo(shotStart);
  }

  async function saveHostLayout() {
    setSavingHost(true);
    try {
      const result = await onAction('save_host_layout', {...backgroundDraft, hostEvents: hostEvents.map(hostIntent).map(event => ({
        id: event.id, cue: event.cue, wordId: event.wordId, mode: event.mode, position: event.position,
        composition: event.composition, beatRef: event.beatRef,
        placement: event.placement, size: event.size, locked: event.locked, frameOffset: event.frameOffset,
        transition: event.transition, durationFrames: event.durationFrames, reason: event.reason,
        ...(event.autoCrop ? {} : {crop: event.crop}),
      }))});
      if (result) setHostDraft(null);
    } finally {
      setSavingHost(false);
    }
  }

  const togglePlay = useCallback(() => {
    if (!playerInstance) return;
    if (playerInstance.isPlaying?.() || playing) {
      playerInstance.pause();
    } else {
      if (currentFrame >= maxFrame) {
        playerInstance.seekTo(0);
      }
      playerInstance.play();
    }
  }, [playerInstance, playing, currentFrame, maxFrame]);

  const stepFrame = useCallback(delta => {
    if (!playerInstance) return;
    if (playerInstance.isPlaying?.() || playing) playerInstance.pause();
    const base = typeof playerInstance.getCurrentFrame === 'function' ? playerInstance.getCurrentFrame() : currentFrame;
    seekTo(base + delta, true);
  }, [playerInstance, playing, currentFrame, seekTo]);

  const jumpScene = useCallback(delta => {
    if (!scenes.length) return;
    const nextIdx = Math.max(0, Math.min(scenes.length - 1, activeSceneIndex + delta));
    setLoopIndex(nextIdx);
    seekTo(scenes[nextIdx].start, false);
  }, [scenes, activeSceneIndex, seekTo]);

  const toggleLoop = useCallback(() => {
    setLoopShot(prev => {
      const next = !prev;
      if (next) setLoopIndex(activeSceneIndex);
      return next;
    });
  }, [activeSceneIndex]);

  // Global keyboard shortcuts with strict focus guard for inputs/menus/dialogs/buttons
  useEffect(() => {
    function onKeyDown(event) {
      if (!shouldHandleTimelineKey(event)) return;
      if (event.key === ' ') {
        event.preventDefault();
        togglePlay();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        stepFrame(-1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        stepFrame(1);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [togglePlay, stepFrame]);

  // Pointer scrubbing math for the timeline deck
  const frameFromPointer = useCallback(clientX => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    const ratio = (clientX - rect.left) / rect.width;
    return ratioToFrame(ratio, totalFrames);
  }, [totalFrames]);

  const onTrackPointerDown = useCallback((event, clickFrame = null) => {
    if (event.button !== 0) return;
    const target = event.currentTarget;
    target.setPointerCapture?.(event.pointerId);
    dragStateRef.current = {startX: event.clientX, moved: false, clickFrame};
    if (clickFrame === null) {
      setScrubbing(true);
      seekTo(frameFromPointer(event.clientX), true);
    }
  }, [frameFromPointer, seekTo]);

  const onTrackPointerMove = useCallback(event => {
    const drag = dragStateRef.current;
    if (!drag) return;
    if (!drag.moved && Math.abs(event.clientX - drag.startX) > 4) {
      drag.moved = true;
      setScrubbing(true);
    }
    if (drag.moved || drag.clickFrame === null) {
      seekTo(frameFromPointer(event.clientX), true);
    }
  }, [frameFromPointer, seekTo]);

  const onTrackPointerUp = useCallback(() => {
    const drag = dragStateRef.current;
    dragStateRef.current = null;
    setScrubbing(false);
    if (drag && !drag.moved && drag.clickFrame !== null) {
      seekTo(drag.clickFrame, true);
    }
  }, [seekTo]);

  const activeSceneCaptions = useMemo(() => {
    if (!activeScene) return [];
    const low = (activeScene.start + audioStart) / fps;
    const high = (activeScene.end + audioStart) / fps;
    return captions.filter(cue => cue.end > low + 0.01 && cue.start < high - 0.01);
  }, [activeScene, captions, fps, audioStart]);

  const spokenForScene = useMemo(() => {
    if (activeSceneCaptions.length) {
      return activeSceneCaptions.map(cue => cue.text).join('');
    }
    return activeScene?.anchor || '';
  }, [activeSceneCaptions, activeScene]);

  const ticks = useMemo(() => buildTicks(totalFrames, fps), [totalFrames, fps]);
  const playheadPct = frameToPercent(currentFrame, totalFrames);

  if (!timeline) {
    return <section className="wb-empty-stage">
      <h2>暂无可审片的时间线</h2>
      <p>当前任务还没有生成全片时间线，可返回前序步骤继续制作。</p>
    </section>;
  }

  const activeFeedback = sceneFeedback[activeSceneIndex] || '';
  const isKeyShot = explainer && activeSceneIndex === keySampleIndex;
  const activeShotTypeLabel = activeScene?.shotType && job.scenario?.shotTypes?.[activeScene.shotType];

  return <div className="wb-review-shell" data-scrubbing={scrubbing ? 'true' : 'false'}>
    <div className="wb-review-main">
      {/* Left rail: Shot list with real thumbnails */}
      <aside className="wb-pane wb-pane-left wb-review-shots" aria-label="镜头清单">
        <div className="wb-pane-header">
          <span className="wb-pane-title">镜头清单</span>
          <span className="wb-mono wb-muted">{scenes.length} 镜</span>
        </div>
        <div className="wb-shot-list">
          {scenes.map((scene, index) => {
            const selected = index === activeSceneIndex;
            const shotKey = explainer && index === keySampleIndex;
            const durSec = (scene.end - scene.start) / fps;
            return <button key={`${index}:${scene.start}`} type="button"
              className={`wb-shot-card${selected ? ' is-active' : ''}`}
              aria-current={selected ? 'true' : undefined}
              onClick={() => {setLoopIndex(index); seekTo(scene.start, false);}}>
              <div className="wb-shot-thumb" style={{aspectRatio: `${width} / ${height}`}}>
                {watchable && <img loading="lazy" src={`${media}scene/${index}.png?v=${job.version}`} alt={`第 ${index + 1} 镜缩略帧`}/>}
                <span className="wb-shot-tc wb-mono">{formatShortSeconds(scene.start / fps)}</span>
                {shotKey && <span className="wb-key-tag">关键镜</span>}
              </div>
              <div className="wb-shot-card-body">
                <div className="wb-shot-card-top">
                  <span className="wb-shot-num wb-mono">{String(index + 1).padStart(2, '0')}</span>
                  <span className="wb-shot-dur wb-mono">{durSec.toFixed(1)}s</span>
                </div>
                <strong className="wb-shot-card-title">{scene.title || scene.anchor || `镜头 ${index + 1}`}</strong>
                <span className="wb-shot-card-meta">
                  {scene.shotType ? (job.scenario?.shotTypes?.[scene.shotType] || scene.shotType)
                    : scene.cinema?.length ? `${scene.cinema.length} 个子镜` : '旧版镜头'}
                </span>
              </div>
            </button>;
          })}
        </div>
      </aside>

      {/* Center: preview at the project's aspect ratio */}
      <section className="wb-monitor-column" aria-label="成片监看区">
        <div className="wb-monitor-bar">
          <div className="wb-monitor-meta">
            <span className="wb-monitor-badge">
              {replica ? '全片审片' : explainer ? 'AI 科普审片' : commercial ? '商业片审片' : '旧版画面审片'}
            </span>
            <span className="wb-monitor-shot-label">
              第 {activeSceneIndex + 1} / {scenes.length} 镜
              {activeScene?.title ? ` · ${activeScene.title}` : ''}
              {isKeyShot ? ' · 关键镜头' : ''}
            </span>
          </div>
          <div className="wb-monitor-tc wb-mono">
            <span>{formatTimecode(currentFrame, fps)}</span>
            <span className="wb-tc-sep">/</span>
            <span>{formatTimecode(maxFrame, fps)}</span>
            <span className="wb-tc-frame">帧 {currentFrame} / {maxFrame} · {fps}fps</span>
          </div>
        </div>

        <div className="wb-monitor-well">
          {watchable ? <div className="wb-monitor-frame" style={{'--monitor-ratio': width / height}}>
            <Player
              ref={setPlayerInstance}
              component={live ? HostEditingFilm : Film}
              durationInFrames={totalFrames}
              compositionWidth={width}
              compositionHeight={height}
              fps={fps}
              clickToPlay
              acknowledgeRemotionLicense
              style={{width: '100%', height: '100%'}}
              inputProps={playerInputProps}
            />
          </div> : <div className="wb-monitor-placeholder">请重新生成关键镜头试看。</div>}
        </div>

        <div className="wb-monitor-caption-strip" aria-live="off">
          <span className="wb-caption-tag">当前字幕</span>
          <span className="wb-caption-text">{activeCaption ? activeCaption.text : '（当前帧无字幕）'}</span>
        </div>
      </section>

      {/* Right inspector: Active shot details, beats, scoped revision, pre-export summary */}
      <aside className="wb-pane wb-pane-right wb-review-inspector" aria-label="镜头检查与返修">
        {activeScene && <>
          <div className="wb-pane-header">
            <span className="wb-pane-title">第 {activeSceneIndex + 1} 镜详情</span>
            <span className="wb-mono wb-muted">
              {formatShortSeconds(activeScene.start / fps)} – {formatShortSeconds(activeScene.end / fps)}
            </span>
          </div>

          <StyleReview review={timeline.styleReview} onSelect={index => {
            if (!scenes[index]) return;
            setLoopIndex(index);
            seekTo(scenes[index].start, false);
          }}/>
          <ShotDirection job={job} scene={activeScene} assets={job.evidence}/>

          {live && current && job.stage === 'final' && ['cancelled', 'paused', 'failed'].includes(job.status) &&
            <button type="button" className="secondary" onClick={() => onAction('review_host')}>返回审片调整人像</button>}
          {live && current && job.stage === 'preview' && (job.recording?.phase === 'analyzing' ||
            hostEditable && !timeline.hostEffects) &&
            <HostBackground job={job} disabled={busy || Boolean(draftEvents)} onAction={onAction}
              onPreview={() => playerInstance?.pause()}/>}
          {hostEditable && <div className="wb-inspector-section wb-form-stack">
            <span className="wb-field-label">真人与动画 · {activeHost ? hostLabel(activeHost) : '纯动画 / 素材'}</span>
            {timeline.hostEffects && <small className="wb-muted-copy">
              {backgroundLabels[backgroundMode(displayTimeline.hostEffects)]}背景 · {timeline.hostEffects.gestures ?
                `识别到 ${timeline.gestures.length} 段手势` : '手势联动关闭'}
            </small>}
            {timeline.hostEffects && <BackgroundPicker effects={displayTimeline.hostEffects} key={displayTimeline.hostEffects.color}
              disabled={busy || savingHost} onChange={background => {
                playerInstance?.pause();
                setHostDraft({version: job.version, background, events: hostEvents.map(event =>
                  ({...event, cutout: background.background === 'transparent'}))});
              }}/>}
            {activeHost?.mode === 'pip' && activeHost.faceEdgeFrame != null &&
              <button type="button" className="text-button" onClick={() => {
                playerInstance?.pause();
                seekTo(activeHost.faceEdgeFrame - audioStart);
              }}>查看原片人脸可能出框的位置</button>}
            {activeHost?.autoLayout?.mode === 'pip' && activeHost.mode === 'hidden' &&
              <small className="wb-muted-copy">这段没有足够留白，已自动隐藏真人，原声继续。</small>}
            {activeHost?.dip && <small className="wb-muted-copy">已避开主体，淡出后换位。</small>}
            <button type="button" className="secondary" aria-pressed={editingHost} disabled={busy}
              onClick={() => {
                if (!editingHost) playerInstance?.pause();
                setEditingHost(!editingHost);
              }}>{editingHost ? '结束调整' : '调整真人构图'}</button>
            {editingHost && <>
              {activeHost && <label className="wb-field"><span>当前出镜段</span>
                <Select aria-label="当前出镜段" disabled={busy} value={activeHost.composition || (activeHost.mode === 'pip' ? 'inset' : 'visual')}
                  onChange={value => patchHost(activeHost.id, compositionPatch(value))}
                  options={Object.entries(compositionLabels).map(([value,label]) => ({value,label}))}/>
              </label>}
              <button type="button" className="text-button" disabled={busy} onClick={() =>
                setHostDraft({version: job.version, background: backgroundDraft, events: hostEvents.map(event => event.locked ? event : hostIntent(event))})}>
                全片自动编排（保留锁定）</button>
              {activeHost?.mode === 'pip' && currentFrame + audioStart < activeHost.endFrame &&
                <button type="button" className="text-button" disabled={busy}
                  onClick={() => seekTo(activeHost.endFrame - audioStart)}>跳到圆窗落位</button>}
              {canSplitHost && <button type="button" className="text-button" disabled={busy}
                onClick={splitHostAtShot}>从本镜起单独调整</button>}
              {activeHost?.mode === 'pip' && (activeHost.locked || activeHost.placement && !activeHost.autoLayout) &&
                <button type="button" className="text-button" disabled={busy}
                  onClick={() => patchHost(activeHost.id, {placement: undefined, locked: false})}>自动落位</button>}
            </>}
            {draftEvents && <div className="wb-live-actions">
              <button type="button" className="primary" disabled={busy || savingHost} onClick={saveHostLayout}>
                {savingHost ? '正在保存真人构图…' : '保存真人构图'}
              </button>
              <button type="button" className="text-button" disabled={busy}
                onClick={() => setHostDraft(null)}>撤销未保存调整</button>
            </div>}
          </div>}

          <div className="wb-inspector-section">
            <div className="wb-inspector-badges">
              {activeShotTypeLabel && <span className="wb-pill">{activeShotTypeLabel}</span>}
              {isKeyShot && <span className="wb-pill wb-pill-accent">关键镜头</span>}
              {activeScene.cinema?.length > 0 && <span className="wb-pill">{activeScene.cinema.length} 个 3D 子镜</span>}
            </div>
            <h3 className="wb-inspector-heading">{activeScene.title || `第 ${activeSceneIndex + 1} 镜`}</h3>
            {activeScene.takeaway && <p className="wb-inspector-takeaway">{activeScene.takeaway}</p>}
          </div>

          <div className="wb-inspector-section">
            <div className="wb-field-label">对应口播</div>
            <p className="wb-spoken-box">{spokenForScene || '（未记录本镜口播）'}</p>
          </div>

          {((!activeScene.direction && activeScene.visualAction) || activeScene.camera) && <div className="wb-inspector-section wb-kv-list">
            {!activeScene.direction && activeScene.visualAction && <div><span className="wb-field-label">主体动作</span><p>{activeScene.visualAction}</p></div>}
            {activeScene.camera && <div><span className="wb-field-label">机位与景别</span><p>{activeScene.camera}</p></div>}
          </div>}

          {Array.isArray(activeScene.beats) && activeScene.beats.length > 0 ? <div className="wb-inspector-section">
            <div className="wb-field-label">动作拍点</div>
            <ul className="wb-beat-jump-list">
              {activeScene.beats.map((beat, idx) => {
                const beatActive = currentFrame >= beat.frame &&
                  (idx === activeScene.beats.length - 1 ? currentFrame < activeScene.end : currentFrame < activeScene.beats[idx + 1].frame);
                return <li key={`${idx}:${beat.cue}`}>
                  <button type="button" className={`wb-beat-jump${beatActive ? ' is-active' : ''}`}
                    onClick={() => seekTo(beat.frame, false)}>
                    <span className="wb-mono wb-beat-tc">{formatShortSeconds(beat.frame / fps)}</span>
                    <span className="wb-beat-copy">
                      <strong>{beat.label}</strong>
                      {beat.value && <small>{beat.value}</small>}
                      {!beat.value && beat.cue && <small>「{beat.cue}」</small>}
                    </span>
                  </button>
                </li>;
              })}
            </ul>
          </div> : Array.isArray(activeScene.labels) && activeScene.labels.length > 0 ? <div className="wb-inspector-section">
            <div className="wb-field-label">画面要点</div>
            <div className="wb-inspector-badges">
              {activeScene.labels.map((item, idx) => <span key={idx} className="wb-pill">{item}</span>)}
            </div>
          </div> : null}

          {!readOnly && watchable && canRedoFromTimeline && <div className="wb-inspector-section wb-revision-box">
            <label className="wb-field-label" htmlFor={`redo-feedback-${activeSceneIndex}`}>
              单镜返修 · 第 {activeSceneIndex + 1} 镜
            </label>
            {isKeyShot && <p className="wb-scope-note">重做后需重新确认关键镜头。</p>}
            <textarea
              id={`redo-feedback-${activeSceneIndex}`}
              rows={3}
              maxLength={500}
              disabled={busy}
              placeholder="修改意见（可选）"
              value={activeFeedback}
              onChange={event => setSceneFeedback(prev => ({...prev, [activeSceneIndex]: event.target.value}))}
            />
            <button type="button" className="secondary wb-full-btn" disabled={busy}
              onClick={() => onAction(batchPreview ? 'redo_visual_shot' : 'redo_scene', {
                sceneIndex: activeSceneIndex, feedback: activeFeedback,
                ...(batchPreview ? {preview: batchPreview, batchId: job.shotProgress.id} : {}),
              })}>
              重做第 {activeSceneIndex + 1} 镜
            </button>
          </div>}

          {!readOnly && <div className="wb-inspector-section wb-export-summary">
            <div className="wb-field-label">导出前核对</div>
            <dl className="wb-fact-grid">
              <div><dt>时长</dt><dd className="wb-mono">{formatDurationLabel(totalFrames / fps)}</dd></div>
              <div><dt>规格</dt><dd className="wb-mono">{width}×{height} · {fps}fps</dd></div>
              <div><dt>镜头 / 字幕</dt><dd className="wb-mono">{scenes.length} 镜 · {captions.length} 条</dd></div>
              <div>
                <dt>{explainer ? '关键镜' : '画面版本'}</dt>
                <dd>{explainer
                  ? (keyMatches ? `第 ${keySampleIndex + 1} 镜已匹配` : '需更新关键镜试看')
                  : (commercial ? '商业片镜头已就绪' : '旧版画面（需升级）')}</dd>
              </div>
            </dl>
            {ready && !draftEvents && Number.isFinite(job.pictureProgress) && <p className="wb-audio-distinction">
              {job.pictureProgress === 100 ? '画面已预渲染，确认后将核验并合成音轨。' : `后台渲染画面 ${job.pictureProgress}%，现在确认可接着导出。`}
            </p>}
            {!live && !replica && <p className="wb-audio-distinction">
              预览使用原声，导出时加入配乐和拟音。
            </p>}
            <button type="button" className="primary wb-full-btn" disabled={busy || Boolean(draftEvents) || (ready && timeline.styleReview?.status === 'blocked')}
              onClick={() => onAction(ready ? 'approve' : 'upgrade_visuals')}>
              {ready ? '确认并导出全片' : replica ? '按参考重做试看' : explainer ? '更新关键镜头试看' : '升级为商业片画面'}
            </button>
            {explainer && <ProjectRestyle {...{job, styleOptions, onAction, actionError}} disabled={busy || Boolean(draftEvents)}/>}
          </div>}

          {!readOnly && <details className="wb-inspector-secondary">
            <summary>重做与修改</summary>
            <div className="wb-secondary-body">
              <ModelSettingsLink label="分镜模型" model={storyboardModel} onClick={openStoryboardSettings}/>
              <div className="wb-secondary-buttons">
                <button type="button" className="secondary" disabled={busy}
                  onClick={() => setSecondaryMode(secondaryMode === 'board' ? null : 'board')}>
                  整套重做分镜
                </button>
                {explainer
                  ? <button type="button" className="secondary" disabled={busy} onClick={() => onRewind('style')}>返回分镜编辑</button>
                  : <button type="button" className="secondary" disabled={busy}
                      onClick={() => setSecondaryMode(secondaryMode === 'style' ? null : 'style')}>换风格重做</button>}
                <button type="button" className="secondary" disabled={busy}
                  onClick={() => onRewind(job.sourceType === 'recording' ? 'recording' : job.sourceType === 'audio' ? 'voice' : 'script')}>
                  {job.sourceType === 'recording' ? '返回校对实录' : job.sourceType === 'audio' ? '返回核对口播' : '退回改稿'}
                </button>
              </div>
              {secondaryMode === 'board' && <div className="wb-secondary-form">
                <label className="wb-field-label" htmlFor="redo-all-feedback">整套分镜修改意见</label>
                <textarea id="redo-all-feedback" rows={2} maxLength={500} value={boardFeedback}
                  placeholder="例如：整体节奏更紧凑，强化具体数据变化" onChange={event => setBoardFeedback(event.target.value)}/>
                <p className="wb-secondary-warn">会按修改意见重新生成全片分镜。</p>
                <button type="button" className="secondary" disabled={busy}
                  onClick={() => onAction('redo_storyboard', {feedback: boardFeedback})}>提交并整套重做</button>
              </div>}
              {secondaryMode === 'style' && !explainer && <div className="wb-secondary-form">
                <StylePicker value={style} onChange={setStyle} onReading={() => {}} disabled={busy}/>
                <label className="wb-field-label" htmlFor="redo-style-feedback">风格调整意见（可选）</label>
                <textarea id="redo-style-feedback" rows={2} maxLength={500} value={boardFeedback}
                  onChange={event => setBoardFeedback(event.target.value)}/>
                <button type="button" className="secondary" disabled={busy}
                  onClick={() => onAction('change_style', {feedback: boardFeedback, visualStyle: style})}>按新风格重做全片</button>
              </div>}
            </div>
          </details>}
        </>}
      </aside>
    </div>

    {/* Playback controls and timeline */}
    <section className="wb-timeline-deck" aria-label="时间线与走带控制">
      <div className="wb-transport-bar">
        <div className="wb-transport-controls">
          <button type="button" className="wb-tbtn" onClick={() => jumpScene(-1)} disabled={activeSceneIndex <= 0}
            aria-label="上一镜">上一镜</button>
          <button type="button" className="wb-tbtn" onClick={() => stepFrame(-1)} disabled={currentFrame <= 0}
            aria-label="前一帧" aria-keyshortcuts="ArrowLeft" title="前一帧（左方向键）">−1 帧</button>
          <button type="button" className="wb-tbtn wb-tbtn-primary" onClick={togglePlay}
            aria-keyshortcuts="Space" title="播放或暂停（空格键）" aria-label={playing ? '暂停播放' : '播放全片'}>{playing ? '暂停' : '播放'}</button>
          <button type="button" className="wb-tbtn" onClick={() => stepFrame(1)} disabled={currentFrame >= maxFrame}
            aria-label="后一帧" aria-keyshortcuts="ArrowRight" title="后一帧（右方向键）">+1 帧</button>
          <button type="button" className="wb-tbtn" onClick={() => jumpScene(1)} disabled={activeSceneIndex >= scenes.length - 1}
            aria-label="下一镜">下一镜</button>
          <button type="button" className={`wb-tbtn${loopShot ? ' is-active' : ''}`} aria-pressed={loopShot}
            onClick={toggleLoop}>循环本镜</button>
        </div>
        <div className="wb-transport-hint">
          <span className="wb-mono">{formatTimecode(currentFrame, fps)} / {formatTimecode(maxFrame, fps)}</span>
        </div>
      </div>

      <div className="wb-timeline-scroll">
        <div className="wb-timeline-tracks"
          onPointerMove={onTrackPointerMove} onPointerUp={onTrackPointerUp} onPointerCancel={onTrackPointerUp}>
          {/* Ruler */}
          <div className="wb-track-row wb-ruler-row">
            <span className="wb-track-label">时间尺</span>
            <div className="wb-track-lane wb-ruler-lane" ref={trackRef}
              onPointerDown={event => onTrackPointerDown(event, null)}
              role="slider" aria-label="拖动播放头寻帧" aria-valuemin={0} aria-valuemax={maxFrame} aria-valuenow={currentFrame}>
              {ticks.map((sec, i) => {
                const left = Math.min(100, (sec / (totalFrames / fps)) * 100);
                return <span key={i} className="wb-ruler-tick" style={{left: `${left}%`}}>
                  <i aria-hidden="true"/>
                  <em className="wb-mono">{formatShortSeconds(sec)}</em>
                </span>;
              })}
              <span className="wb-playhead-cap" style={{left: `${playheadPct}%`}} aria-hidden="true"/>
            </div>
          </div>

          {/* Shot Track */}
          <div className="wb-track-row">
            <span className="wb-track-label">画面轨</span>
            <div className="wb-track-lane wb-shot-lane" onPointerDown={event => {
              if (event.target === event.currentTarget) onTrackPointerDown(event, null);
            }}>
              {scenes.map((scene, index) => {
                const {leftPct, widthPct} = rangeToPercent(scene.start, scene.end, totalFrames);
                const selected = index === activeSceneIndex;
                const shotKey = explainer && index === keySampleIndex;
                return <button key={`${index}:${scene.start}`} type="button"
                  className={`wb-track-clip${selected ? ' is-active' : ''}${shotKey ? ' is-key' : ''}`}
                  style={{left: `${leftPct}%`, width: `${widthPct}%`}}
                  title={`第 ${index + 1} 镜：${scene.title || scene.anchor} (${formatShortSeconds(scene.start / fps)} – ${formatShortSeconds(scene.end / fps)})`}
                  onPointerDown={event => {event.stopPropagation(); onTrackPointerDown(event, scene.start);}}>
                  <span className="wb-mono">{String(index + 1).padStart(2, '0')}</span>
                  <span>{scene.title || `镜 ${index + 1}`}</span>
                </button>;
              })}
              <span className="wb-playhead-line" style={{left: `${playheadPct}%`}} aria-hidden="true"/>
            </div>
          </div>

          {live && <div className="wb-track-row">
            <span className="wb-track-label">主讲人轨</span>
            <div className="wb-track-lane wb-shot-lane">
              {[...(hostEvents[0]?.frame === 0 ? [] : [{id: 'opening', mode: 'hidden', frame: 0, cue: '开场'}]), ...hostEvents]
                .map((event, i, events) => {
                  const start = event.frame - audioStart;
                  const {leftPct, widthPct} = rangeToPercent(start, (events[i + 1]?.frame ?? totalFrames + audioStart) - audioStart, totalFrames);
                  return <button type="button" className={`wb-track-clip${currentFrame >= start &&
                    currentFrame < (events[i + 1]?.frame ?? totalFrames + audioStart) - audioStart ? ' is-active' : ''}`}
                    key={event.id} style={{left: `${leftPct}%`, width: `${widthPct}%`}}
                    title={`${hostLabel(event)} · ${event.cue}`}
                    onClick={() => {playerInstance?.seekTo(Math.max(0, start));}}>
                    <span>{hostLabel(event)}</span><span>{event.cue}</span>
                  </button>;
                })}
              <span className="wb-playhead-line" style={{left: `${playheadPct}%`}} aria-hidden="true"/>
            </div>
          </div>}
          {live && timeline.gestures?.length > 0 && <div className="wb-track-row">
            <span className="wb-track-label">手势轨</span>
            <div className="wb-track-lane wb-caption-lane">
              {timeline.gestures.map(g => {
                const start = g.start - audioStart, end = g.end - audioStart;
                const {leftPct, widthPct} = rangeToPercent(start, end, totalFrames);
                const label = gestureLabels[g.kind];
                return <button key={g.hand + '-' + g.start} type="button"
                  className={`wb-caption-clip${currentFrame >= start && currentFrame < end ? ' is-active' : ''}`}
                  title={`${label} · ${formatShortSeconds(start / fps)}`}
                  style={{left: `${leftPct}%`, width: `${widthPct}%`, minWidth: 5}}
                  onClick={() => {playerInstance?.pause(); seekTo(start + 2);}}>{label}</button>;
              })}
              <span className="wb-playhead-line" style={{left: `${playheadPct}%`}} aria-hidden="true"/>
            </div>
          </div>}
          {live && hostIssues.length > 0 && <div className="wb-track-row">
            <span className="wb-track-label">遮挡提示</span>
            <div className="wb-live-actions">
              {hostIssues.map(issue => <button className="wb-tbtn" key={`${issue.eventId}:${issue.frame}:${issue.object}`}
                onClick={() => playerInstance?.seekTo(issue.frame - audioStart)}>
                帧 {issue.frame} · {issue.object}
              </button>)}
            </div>
          </div>}

          {/* Caption Track */}
          <div className="wb-track-row">
            <span className="wb-track-label">字幕轨</span>
            <div className="wb-track-lane wb-caption-lane" onPointerDown={event => {
              if (event.target === event.currentTarget) onTrackPointerDown(event, null);
            }}>
              {captions.map((cue, index) => {
                const local = captionToLocalFrames(cue, fps, audioStart, totalFrames);
                const {leftPct, widthPct} = rangeToPercent(local.start, local.end, totalFrames);
                const selected = index === activeCaptionIndex;
                return <button key={`${index}:${cue.start}`} type="button"
                  className={`wb-caption-clip${selected ? ' is-active' : ''}`}
                  style={{left: `${leftPct}%`, width: `${widthPct}%`}}
                  title={`${formatShortSeconds(cue.start)}：${cue.text}`}
                  onPointerDown={event => {event.stopPropagation(); onTrackPointerDown(event, local.start);}}>
                  <span>{cue.text}</span>
                </button>;
              })}
              <span className="wb-playhead-line" style={{left: `${playheadPct}%`}} aria-hidden="true"/>
            </div>
          </div>
        </div>
      </div>
    </section>
  </div>;
}
