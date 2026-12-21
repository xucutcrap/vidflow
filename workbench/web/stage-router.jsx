import React, {lazy, useEffect, useState} from 'react';
import {Select} from 'antd';
import {initialStyle, StylePicker} from './styles';
import {request} from './api';
import {SkeletonLines, selectClassNames, effortOptions, useMinSkeleton} from './ui';
import {PromptReview} from './script-review';
import {VoiceReview, VoiceUploadReview} from './voice-review';

const ExplainerReview = lazy(() => import('./explainer-review').then(m => ({default: m.ExplainerReview})));
const TimelineReview = lazy(() => import('./timeline-review').then(m => ({default: m.TimelineReview})));
const RecordingReview = lazy(() => import('./recording-review').then(m => ({default: m.RecordingReview})));

/* ============================================================================
   Legacy Storyboard Views (non-scenario tasks compatibility)
   ============================================================================ */
function StoryboardStyleReview({job, busy, onAction, modelProps, readOnly = false}) {
  const [style, setStyle] = useState(() => job.visualStyleSelection ? {...initialStyle, ...job.visualStyleSelection} : initialStyle);
  const [readingStyle, setReadingStyle] = useState(false);
  const [model, setModel] = useState(() => job.storyboardModelId || job.modelId || modelProps.modelId || '');
  const [effort, setEffort] = useState(() => job.storyboardReasoningEffort || job.reasoningEffort || 'high');
  const models = modelProps.modelProvider?.visibleModels || [];
  useEffect(() => {
    if (!readOnly && models.length && !models.includes(model)) setModel(models.includes(job.modelId) ? job.modelId : models[0]);
  }, [models, model, job.modelId, readOnly]);
  const working = ['queued', 'running'].includes(job.status);
  const locked = busy || readingStyle || readOnly || job.status !== 'review';

  return <section className="wb-workspace wb-legacy-workspace" id="task-review" aria-labelledby="style-step-title">
    <div className="wb-legacy-body">
      <div className="wb-pane-header">
        <h2 id="style-step-title" className="wb-pane-title">旧版任务 · 画风与分镜设置</h2>
        <span className="wb-pill">兼容模式</span>
      </div>
      <div className="wb-legacy-controls">
        <label className="wb-field">
          <span>分镜模型</span>
          <Select className="workbench-select" classNames={selectClassNames} aria-label="分镜模型"
            value={model || undefined} disabled={locked || !models.length} placeholder="请先设置模型"
            options={(readOnly && model && !models.includes(model) ? [...models, model] : models).map(v => ({value: v, label: v}))}
            onChange={setModel}/>
        </label>
        <label className="wb-field">
          <span>推理强度</span>
          <Select className="workbench-select" classNames={selectClassNames} aria-label="分镜推理强度"
            value={effort} disabled={locked} onChange={setEffort} options={effortOptions}/>
        </label>
        {!readOnly && <button type="button" className="text-button" onClick={modelProps.openSettings}>配置分镜模型</button>}
      </div>
      <StylePicker value={style} onChange={setStyle} disabled={locked} onReading={setReadingStyle}/>
      {working && <p className="wb-status-note" role="status">{job.status === 'queued' ? '已加入队列，等待制作分镜…' : '正在设计分镜与画面，请稍候…'}</p>}
    </div>
    {!readOnly && <footer className="wb-bottom-bar">
      <div className="wb-bottom-actions">
        <button type="button" className="primary" disabled={locked || !models.includes(model)}
          onClick={() => onAction('approve_style', {visualStyle: style, model, reasoningEffort: effort})}>
          确认画风并制作分镜
        </button>
      </div>
    </footer>}
  </section>;
}

function TextStoryboardReview({job, busy, onAction, modelProps}) {
  const [model, setModel] = useState(() => job.storyboardModelId || job.modelId || modelProps.modelId || '');
  const [effort, setEffort] = useState(() => job.storyboardReasoningEffort || job.reasoningEffort || 'high');
  const [feedback, setFeedback] = useState('');
  const [scenes, setScenes] = useState(() => job.storyboardText?.scenes || []);
  const models = modelProps.modelProvider?.visibleModels || [];
  useEffect(() => {
    if (models.length && !models.includes(model)) setModel(models[0]);
  }, [models, model]);
  useEffect(() => {
    setScenes(job.storyboardText?.scenes || []);
  }, [job.id, job.version]);
  const locked = busy || job.status !== 'review';

  return <section className="wb-workspace wb-legacy-workspace" id="task-review">
    <div className="wb-legacy-body">
      <div className="wb-pane-header">
        <h2 className="wb-pane-title">文本分镜复核</h2>
      </div>
      <div className="wb-legacy-controls">
        <label className="wb-field"><span>分镜模型</span>
          <Select className="workbench-select" classNames={selectClassNames} value={model || undefined} disabled={locked}
            options={models.map(v => ({value: v, label: v}))} onChange={setModel}/></label>
        <label className="wb-field"><span>推理强度</span>
          <Select className="workbench-select" classNames={selectClassNames} value={effort} disabled={locked}
            options={effortOptions} onChange={setEffort}/></label>
        <button type="button" className="text-button" onClick={modelProps.openSettings}>配置分镜模型</button>
      </div>
      {scenes.length > 0 && <div className="wb-legacy-scene-list">
        {scenes.map((scene, idx) => <div key={idx} className="wb-beat-card">
          <div className="wb-beat-card-head">
            <strong>第 {idx + 1} 镜 · {scene.title}</strong>
            <span className="wb-mono wb-muted">{scene.kind}</span>
          </div>
          <p className="wb-muted-copy">词锚：{scene.anchor}</p>
        </div>)}
      </div>}
      <label className="wb-field">
        <span>修改意见（可选）</span>
        <textarea rows={2} value={feedback} disabled={locked} onChange={event => setFeedback(event.target.value)}/>
      </label>
    </div>
    <footer className="wb-bottom-bar">
      <div className="wb-bottom-meta"><span>确认文本分镜后继续制作画面。</span></div>
      <div className="wb-bottom-actions">
        <button type="button" className="secondary" disabled={locked || !models.includes(model)}
          onClick={() => onAction('generate_storyboard_text', {model, reasoningEffort: effort, feedback})}>
          重新生成分镜
        </button>
        {job.storyboardPhase === 'text_review' && <button type="button" className="primary" disabled={locked}
          onClick={() => onAction('approve_storyboard_text', {scenes})}>
          确认文本分镜
        </button>}
      </div>
    </footer>
  </section>;
}

/* ============================================================================
   Stage Router
   ============================================================================ */
export function Review({job, busy, onAction, onUploadVoice, onRewind, modelProps, actionError, clearActionError, chooseStyle, setChooseStyle, shotSelection}) {
  if (job.stage === 'article' || job.stage === 'script') {
    return <PromptReview key={job.id} job={job} busy={busy} onAction={onAction} {...modelProps}
      chooseStyle={chooseStyle} setChooseStyle={setChooseStyle}/>;
  }
  if (job.stage === 'recording') return <RecordingReview key={job.id} {...{job, busy, onAction}}/>;
  if (job.stage === 'voice') {
    if (job.productionMode === 'uploaded_voice') {
      return <VoiceUploadReview key={`${job.id}:${job.voiceFull?.version || ''}`}
        {...{job, busy, onAction, onUploadVoice}}/>;
    }
    return <VoiceReview key={job.id} job={job} busy={busy} onAction={onAction}
      openSettings={modelProps.openVoiceSettings}/>;
  }
  if (job.scenario && job.stage === 'storyboard') {
    return <ExplainerReview
      key={`${job.id}:${job.storyboardPhase}`}
      job={job} busy={busy} onAction={onAction} modelProps={modelProps}
      actionError={actionError} clearActionError={clearActionError} shotSelection={shotSelection}/>;
  }
  if (job.stage === 'storyboard' && job.storyboardPhase && job.storyboardPhase !== 'complete') {
    return <TextStoryboardReview key={job.id} job={job} busy={busy} onAction={onAction} modelProps={modelProps}/>;
  }
  if (job.stage === 'storyboard') {
    return <StoryboardStyleReview key={job.id} job={job} busy={busy} onAction={onAction} modelProps={modelProps}/>;
  }
  if (job.stage === 'preview' || (job.stage === 'final' && job.status !== 'completed')) {
    return <TimelineReview key={job.id} job={job} busy={busy || job.status !== 'review'}
      {...{onAction, onRewind, actionError}} styleOptions={modelProps.styleOptions} readOnly={job.status !== 'review'}/>;
  }
  return null;
}

/* ============================================================================
   Lookback View (Read-only inspection of completed steps)
   ============================================================================ */
export function PastStep({job, step, onEdit, onAction, onRewind, busy, openSettings, modelProps, actionError, shotSelection}) {
  const [source, setSource] = useState(null);
  const [sourceError, setSourceError] = useState('');
  const showSourceSkeleton = useMinSkeleton(step === 'source' && !source && !sourceError);
  const [editingSource, setEditingSource] = useState(false);
  const [sourceType, setSourceType] = useState('text');
  const [text, setText] = useState('');
  const [url, setUrl] = useState('');

  useEffect(() => {
    if (step !== 'source') return undefined;
    const controller = new AbortController();
    request(`/api/jobs/${job.id}/source`, null, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setSource(result);
      setSourceType(result.sourceType === 'text' ? 'text' : 'url');
      setText(result.text || result.article?.text || '');
      setUrl(result.url || '');
    }).catch(err => { if (!controller.signal.aborted) setSourceError(err.message); });
    return () => controller.abort();
  }, [job.id, step]);

  if (step === 'recording') return <RecordingReview {...{job, busy, onAction}} readOnly/>;

  if (step === 'storyboard' && job.shotProgress && job.storyboardText?.scenes?.length) {
    return <ExplainerReview job={job} busy={busy} onAction={onAction}
      modelProps={modelProps} actionError={actionError} shotSelection={shotSelection}
      readOnly={job.stage !== 'preview' || job.status !== 'review'}/>;
  }

  if ((step === 'storyboard' || step === 'preview') && job.timeline) {
    return <TimelineReview key={`lookback:${job.id}:${step}`} job={job} busy={busy}
      onAction={onAction} onRewind={onRewind} readOnly/>;
  }

  const mayEdit = ['review', 'failed', 'paused', 'completed'].includes(job.status);
  const mayReturnScript = mayEdit && !['article', 'script'].includes(job.stage);

  return <section className="wb-workspace wb-lookback-workspace" aria-labelledby="lookback-title">
    <div className={`wb-lookback-body${step === 'voice' ? ' wb-lookback-voice' : ''}`}>
      <div className="wb-pane-header">
        <h2 id="lookback-title" className="wb-pane-title">
          {step === 'source' ? '来源内容' : step === 'script' ? '已确认口播稿'
            : step === 'voice' ? (job.sourceType === 'audio' ? '已确认口播' : '已确认配音')
            : step === 'storyboard' ? '分镜' : '交付结果'}
        </h2>
      </div>

      {step === 'source' && <>
        {sourceError && <p className="inline-error" role="alert">{sourceError}</p>}
        {!sourceError && (showSourceSkeleton || !source) && <SkeletonLines rows={6} label="正在读取原文…"/>}
        {!showSourceSkeleton && source && (editingSource ? <form className="wb-form-stack" onSubmit={event => {
          event.preventDefault();
          onEdit('replace_source', sourceType === 'text' ? {sourceType, text} : {sourceType, url});
        }}>
          <div className="wb-two-inputs">
            <label className={`wb-mode-card${sourceType === 'text' ? ' is-active' : ''}`}>
              <input type="radio" name="past-source" checked={sourceType === 'text'} onChange={() => setSourceType('text')}/>
              <strong>粘贴正文</strong>
            </label>
            <label className={`wb-mode-card${sourceType === 'url' ? ' is-active' : ''}`}>
              <input type="radio" name="past-source" checked={sourceType === 'url'} onChange={() => setSourceType('url')}/>
              <strong>文章链接</strong>
            </label>
          </div>
          {sourceType === 'text' ? <label className="wb-field">
            <span>文本内容</span>
            <textarea required maxLength={120000} rows={10} value={text} onChange={event => setText(event.target.value)}/>
          </label> : <label className="wb-field">
            <span>公开文章或 X 帖子链接</span>
            <input type="url" required value={url} onChange={event => setUrl(event.target.value)}/>
            <button type="button" className="text-button" onClick={openSettings}>设置模型</button>
          </label>}
          <div className="wb-bottom-actions">
            <button type="button" className="secondary" onClick={() => setEditingSource(false)}>取消修改</button>
            <button type="submit" className="primary" disabled={busy}>保存并重新读取</button>
          </div>
        </form> : <>
          <div className="wb-lookback-meta">
            <strong>{source.article?.title || job.sourceTitle || '来源内容'}</strong>
            {source.url && <a className="text-button" href={source.url} target="_blank" rel="noreferrer">查看原文</a>}
          </div>
          <div className="wb-lookback-text">{source.article?.text || source.text || '当前任务没有可查看的文章正文。'}</div>
          {mayEdit && <div className="wb-lookback-actions">
            <button type="button" className="secondary" onClick={() => setEditingSource(true)}>替换来源并重做</button>
          </div>}
        </>)}
      </>}

      {step === 'script' && <>
        {job.scriptPrompt && <details className="wb-inspector-secondary">
          <summary>查看本次口播提示词</summary>
          <div className="wb-secondary-body wb-lookback-text">{job.scriptPrompt}</div>
        </details>}
        <div className="wb-lookback-meta"><strong>{job.draft?.title || '口播稿'}</strong></div>
        <div className="wb-lookback-text">{job.draft?.narration || '暂无可查看的口播稿。'}</div>
        {mayReturnScript && <div className="wb-lookback-actions">
          <button type="button" className="secondary" onClick={() => onEdit('script')}>退回编辑口播</button>
        </div>}
      </>}

      {step === 'voice' && <>
        <audio className="wb-lookback-audio" aria-label="完整口播配音" controls preload="metadata"
          src={`/api/jobs/${job.id}/narration.wav?v=${job.voiceFull?.version || job.version}`}>
          浏览器不支持播放音频。
        </audio>
        {job.sourceType === 'audio' && <div className="wb-lookback-text">{job.approvedNarration}</div>}
        {mayReturnScript && <div className="wb-lookback-actions">
          <button type="button" className="secondary" disabled={busy} onClick={() => onEdit('voice')}>
            {job.sourceType === 'audio' ? '返回核对口播'
              : job.productionMode === 'uploaded_voice' ? '更换口播录音' : '重新配置配音'}
          </button>
        </div>}
      </>}

      {step === 'storyboard' && !job.timeline && <>
        <p className="wb-muted-copy">当前没有可查看的已渲染时间线。</p>
        {mayReturnScript && <div className="wb-lookback-actions">
          <button type="button" className="secondary" onClick={() => onEdit('style')}>
            {job.scenario ? '返回分镜编辑' : '修改画风并重做分镜'}
          </button>
        </div>}
      </>}

      {step === 'final' && <p className="wb-muted-copy">成片已交付</p>}
    </div>
  </section>;
}
