import React, {useState} from 'react';
import {backgroundLabels, backgroundMode, defaultColor, portraitBackground} from '../video/host-effects';

export function BackgroundPicker({effects, disabled, onChange}) {
  const mode = backgroundMode(effects);
  const color = effects.color || defaultColor;
  const [draft, setDraft] = useState(color);
  const apply = (background, value) => onChange({background, color: value, cutout: background !== 'original'});
  return <div className="wb-portrait-options">
    <div className="wb-portrait-swatches" role="group" aria-label="全片人像背景">
      {Object.entries(backgroundLabels).map(([id, label]) =>
        <button type="button" key={id} disabled={disabled || (id !== 'original' && !effects.visibleFrames)}
          aria-pressed={mode === id} onClick={() => mode !== id && apply(id, color)}>
          <span aria-hidden="true" style={id === 'original' ? {} :
            {background: portraitBackground({cutout: true, background: id, color}, true),
              backgroundSize: id === 'transparent' ? '10px 10px' : undefined}}/>
          {label}
        </button>)}
    </div>
    {(mode === 'gradient' || mode === 'solid') && <div className="wb-live-actions">
      <label className="wb-portrait-color"><input type="color" aria-label="自定义人像背景颜色" value={draft}
        disabled={disabled} onChange={e => setDraft(e.target.value)}/>
        <span className="wb-mono">{draft.toUpperCase()}</span>
      </label>
      <button className="text-button" type="button" disabled={disabled || draft === color}
        onClick={() => apply(mode, draft)}>应用颜色</button>
    </div>}
    {mode === 'transparent' && <small className="wb-muted-copy">透明区域会透出下方的分镜画面。</small>}
  </div>;
}

export function HostBackground({job, disabled, onAction, onPreview}) {
  const info = job.recording;
  const effects = info?.media?.effects;
  if (!info?.media) return null;
  const analyzing = info.phase === 'analyzing';
  const action = (name, options) => {
    onPreview?.();
    return onAction(name, {recordingRevision: info.recordingRevision, ...options});
  };
  return <section className="wb-portrait-options" aria-label="人像背景">
    <div className="wb-section-bar">
      <strong>人像背景</strong>
      <small className="wb-muted-copy">应用于全片</small>
    </div>
    {analyzing ? ['failed', 'cancelled', 'paused'].includes(job.status) ?
      <button type="button" className="text-button" onClick={() => action('dismiss_host_analysis')}>结束分析，保留原设置</button> :
      <div role="status">本机抠像中 · {job.progress || 0}%
        <progress max={100} value={job.progress || 0} aria-label="人物分析进度"/>
      </div> : <>
      {effects && <BackgroundPicker key={effects.color} effects={effects} disabled={disabled}
        onChange={settings => action('set_host_effects', {...settings, gestures: effects.gestures})}/>}
      {!effects && <small className="wb-muted-copy">{info.canAnalyze
        ? '当前保留原片。抠像后可随时切换透明、纯色或渐变背景。' : '本机抠像需要 macOS 12 或更高版本及 Swift。'}</small>}
      {effects && !effects.visibleFrames && <small className="wb-muted-copy">未检测到清晰人像，已保留原片。</small>}
      {info.canAnalyze && (!effects || job.stage === 'recording' || !effects.visibleFrames) &&
        <button type="button" className={effects ? 'text-button' : 'secondary'} disabled={disabled}
          onClick={() => action('analyze_host')}>{effects ? '重新分析人像与手势' : '本机一键抠像'}</button>}
    </>}
  </section>;
}
