import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Select} from 'antd';
import {request} from './api';
import {SkeletonLines, effortOptions, selectClassNames, useMinSkeleton} from './ui';

export const draftKey = id => `video-factory.draft.${id}`;

/* ============================================================================
   Draft Hook — explicit save states & stale response protection
   ============================================================================ */
function useDraft(job) {
  const hasDraft = Boolean(job.draft);
  const draftRevision = job.draftRevision ?? 0;
  const [savedLocal] = useState(() => {
    if (!hasDraft) return null;
    try {
      const value = JSON.parse(localStorage.getItem(draftKey(job.id)) || 'null');
      return value?.dirty === true && value?.version === job.version && (value?.draftRevision ?? 0) === draftRevision
        ? value
        : null;
    } catch {
      return null;
    }
  });

  const serverTitle = job.draft?.title ?? '';
  const serverNarration = job.draft?.narration ?? '';
  const [title, setTitleState] = useState(savedLocal?.title ?? serverTitle);
  const [narration, setNarrationState] = useState(savedLocal?.narration ?? serverNarration);
  const [saveState, setSaveState] = useState(
    savedLocal && (savedLocal.title !== serverTitle || savedLocal.narration !== serverNarration)
      ? 'local'
      : 'saved',
  );
  const [saveError, setSaveError] = useState('');

  const dirtyRef = useRef(
    !!(savedLocal && (savedLocal.title !== serverTitle || savedLocal.narration !== serverNarration)),
  );
  const seqRef = useRef(0);
  const abortRef = useRef(null);

  const setTitle = useCallback(val => {
    dirtyRef.current = true;
    setSaveState('local');
    setSaveError('');
    setTitleState(val);
  }, []);

  const setNarration = useCallback(val => {
    dirtyRef.current = true;
    setSaveState('local');
    setSaveError('');
    setNarrationState(val);
  }, []);

  useEffect(() => {
    if (!dirtyRef.current || !hasDraft) return undefined;

    try {
      localStorage.setItem(draftKey(job.id), JSON.stringify({
        version: job.version,
        draftRevision,
        dirty: true,
        title,
        narration,
      }));
    } catch {}

    const currentSeq = ++seqRef.current;
    const timer = setTimeout(() => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setSaveState('saving');
      request(`/api/jobs/${job.id}/draft`, {version: job.version, title, narration}, controller.signal)
        .then(() => {
          if (controller.signal.aborted || seqRef.current !== currentSeq) return;
          dirtyRef.current = false;
          try { localStorage.removeItem(draftKey(job.id)); } catch {}
          setSaveState('saved');
          setSaveError('');
        })
        .catch(err => {
          if (controller.signal.aborted || seqRef.current !== currentSeq) return;
          setSaveState('failed');
          setSaveError(err.message || '草稿未能同步到服务，当前仅保存在本机。');
        });
    }, 350);

    return () => clearTimeout(timer);
  }, [job.id, job.version, draftRevision, hasDraft, title, narration]);

  useEffect(() => () => abortRef.current?.abort(), []);

  return {title, setTitle, narration, setNarration, saveState, saveError};
}

/* ============================================================================
   Workspace 2: Script Editing — Source side-by-side + Draft + Prompt/Revision
   ============================================================================ */
function ScriptEditorBody({
  job, busy, onAction,
  prompt, setPrompt, modelProvider, modelId, setModelId, reasoningEffort, setReasoningEffort, openSettings,
}) {
  const {title, setTitle, narration, setNarration, saveState, saveError} = useDraft(job);
  const [feedback, setFeedback] = useState('');
  const [drafts, setDrafts] = useState([]);
  const [compareVersion, setCompareVersion] = useState('');
  const [adoptedVersion, setAdoptedVersion] = useState(null);
  const [historyError, setHistoryError] = useState('');
  const [source, setSource] = useState(null);
  const [sourceError, setSourceError] = useState('');
  const showSourceSkeleton = useMinSkeleton(!source && !sourceError);

  useEffect(() => {
    const controller = new AbortController();
    request(`/api/jobs/${job.id}/source`, null, controller.signal)
      .then(result => { if (!controller.signal.aborted) setSource(result); })
      .catch(err => { if (!controller.signal.aborted) setSourceError(err.message); });
    return () => controller.abort();
  }, [job.id]);

  useEffect(() => {
    const controller = new AbortController();
    request(`/api/jobs/${job.id}/drafts`, null, controller.signal)
      .then(result => { if (!controller.signal.aborted) setDrafts(result.drafts || []); })
      .catch(err => { if (!controller.signal.aborted) setHistoryError(err.message); });
    return () => controller.abort();
  }, [job.id, job.version, job.draftRevision]);

  const working = ['queued', 'running'].includes(job.status);
  const generating = job.stage === 'script' && working;
  const articlePending = job.stage === 'article' && job.status !== 'review';
  const hasDraft = job.stage === 'script' && !!job.draft
    && (job.status === 'review' || generating || ['failed', 'cancelled'].includes(job.status));
  const locked = busy || working || articlePending;

  const selected = drafts.find(item => item.version === Number(compareVersion));
  const currentDraftVersion = job.draftRevision || Math.max(0, ...drafts.map(item => item.version));
  const length = Array.from(narration.trim()).length;
  const estSeconds = Math.round((length / 230) * 60);
  const estLabel = estSeconds >= 60
    ? `${Math.floor(estSeconds / 60)}分${String(estSeconds % 60).padStart(2, '0')}秒`
    : `${estSeconds}秒`;
  const valid = length > 0 && title.trim().length >= 2;
  const visibleModels = modelProvider?.visibleModels || [];

  const saveBadge = saveState === 'saving' ? {text: '正在保存…', cls: 'is-checking'}
    : saveState === 'saved' ? {text: '已保存', cls: 'is-ok'}
      : saveState === 'failed' ? {text: '仅本机保存（同步失败）', cls: 'is-error'}
        : {text: '仅本机草稿', cls: 'is-dirty'};

  return <section className="wb-workspace wb-script-workspace" id="task-review" aria-label="口播稿">
    <div className={`wb-three-col wb-script-grid${hasDraft ? '' : ' is-preparing'}`}>
      {/* Left pane: Scrollable original source */}
      <aside className="wb-pane wb-pane-left wb-source-ref-pane" aria-label="原文对照">
        <div className="wb-pane-header">
          <span className="wb-pane-title">原文对照</span>
          {source?.url && <a className="text-button" href={source.url} target="_blank" rel="noreferrer">查看原文</a>}
        </div>
        {sourceError && <p className="inline-error" role="alert">{sourceError}</p>}
        {!sourceError && (showSourceSkeleton || !source) && <SkeletonLines rows={6} label="正在读取原文…"/>}
        {!showSourceSkeleton && source && <>
          {source.sourceType !== 'text' && <h3 className="wb-ref-title">{source.article?.title || job.sourceTitle || '来源文章'}</h3>}
          <div className="wb-ref-body">
            {source.article?.text || source.text || '暂无原文'}
          </div>
        </>}
      </aside>

      {/* Center pane: Title, narration editor, version compare */}
      {hasDraft && <div className="wb-pane wb-pane-center wb-script-editor-pane">
        <div className="wb-pane-header">
          <h2 className="wb-pane-title">口播稿</h2>
          <span className={`wb-align-pill ${saveBadge.cls}`} role="status">{saveBadge.text}</span>
        </div>

        {saveError && <div className="wb-inline-alert" role="alert"><span>{saveError}</span></div>}
        <label className="wb-field">
          <span className="wb-field-head">
            <span>视频标题</span>
            <span className="wb-mono wb-muted">{Array.from(title.trim()).length} / 48</span>
          </span>
          <input value={title} maxLength={48} disabled={locked}
            onChange={event => setTitle(event.target.value)} placeholder="2–48 字短标题"/>
        </label>

        <label className="wb-field wb-narration-field">
          <span className="wb-field-head">
            <span>口播正文</span>
          </span>
          <textarea id="narration" value={narration} disabled={locked}
            onChange={event => setNarration(event.target.value)}/>
        </label>

        {drafts.length > 1 && <div className="wb-version-box">
          <div className="wb-version-bar">
            <label className="wb-inline-select">
              <span>历史版本对比</span>
              <Select className="workbench-select" classNames={selectClassNames} aria-label="历史版本"
                value={compareVersion} onChange={value => {setCompareVersion(value); setAdoptedVersion(null);}}
                options={[
                  {value: '', label: '选择要对比的版本'},
                  ...drafts.filter(item => item.version !== currentDraftVersion)
                    .map(item => ({value: String(item.version), label: `第 ${item.version} 版`})),
                ]}/>
            </label>
            <button type="button" className="secondary wb-btn-sm" disabled={locked || !selected}
              onClick={() => {
                setTitle(selected.title);
                setNarration(selected.narration);
                setAdoptedVersion(selected.version);
              }}>采用此版本</button>
          </div>
          {adoptedVersion !== null && <p className="wb-save-ok" role="status">已采用第 {adoptedVersion} 版</p>}
          {selected && <div className="wb-compare-grid">
            <div className="wb-compare-col">
              <div className="wb-compare-head"><strong>第 {selected.version} 版</strong></div>
              <p className="wb-compare-title">{selected.title}</p>
              <div className="wb-compare-text">{selected.narration}</div>
            </div>
            <div className="wb-compare-col is-current">
              <div className="wb-compare-head"><strong>当前编辑版</strong></div>
              <p className="wb-compare-title">{title}</p>
              <div className="wb-compare-text">{narration}</div>
            </div>
          </div>}
        </div>}
        {historyError && <p className="inline-error" role="status">历史版本读取失败：{historyError}</p>}
      </div>}

      {/* Right pane: Collapsible prompt, model & revision feedback */}
      <aside className="wb-pane wb-pane-right wb-script-inspector">
        <div className="wb-pane-header">
          <span className="wb-pane-title">生成设置</span>
          <button type="button" className="text-button" onClick={openSettings}>配置口播模型</button>
        </div>

        <div className="wb-form-stack">
          <label className="wb-field">
            <span>生成模型</span>
            <Select className="workbench-select" classNames={selectClassNames} aria-label="生成模型"
              value={modelId || undefined} disabled={locked || !visibleModels.length}
              placeholder="请选择模型" onChange={setModelId}
              options={visibleModels.map(m => ({value: m, label: m}))}/>
          </label>
          <label className="wb-field">
            <span>推理强度</span>
            <Select className="workbench-select" classNames={selectClassNames} aria-label="推理强度"
              value={reasoningEffort} disabled={locked} onChange={setReasoningEffort} options={effortOptions}/>
          </label>
        </div>


        {hasDraft && <div className="wb-inspector-section wb-form-stack">
          <label className="wb-field">
            <span>改稿要求（可选）</span>
            <textarea rows={3} maxLength={500} disabled={locked} value={feedback}
              placeholder="用一个具体问题开场，保留限定语和出处。"
              onChange={event => setFeedback(event.target.value)}/>
          </label>
          <button type="button" className="secondary wb-full-btn" disabled={locked || !prompt?.trim() || !modelId}
            onClick={() => onAction('regenerate', {title, narration, feedback, prompt, model: modelId, reasoningEffort})}>
            重新生成口播稿
          </button>
        </div>}

        <details className="wb-inspector-secondary" open={!hasDraft}>
          <summary>口播提示词</summary>
          <div className="wb-secondary-body wb-secondary-form wb-form-stack">
            <label className="sr-only" htmlFor="script-prompt">口播提示词</label>
            <textarea id="script-prompt" rows={9} maxLength={3000} disabled={locked}
              value={prompt} onChange={event => setPrompt(event.target.value)}/>
            <button type="button" className="secondary wb-btn-sm" disabled={locked}
              onClick={() => setPrompt(job.defaultScriptPrompt)}>恢复默认提示词</button>
          </div>
        </details>
        {!hasDraft && <>
          {!locked && !prompt.trim() && <span className="inline-error" role="status">请填写口播提示词</span>}
          <button type="button" className="primary wb-full-btn" disabled={locked || !prompt.trim() || !modelId}
            onClick={() => onAction('generate_script', {prompt, model: modelId, reasoningEffort})}>
            {generating ? '正在生成口播稿…' : '生成口播稿'}
          </button>
        </>}
      </aside>
    </div>

    {hasDraft && <footer className="wb-bottom-bar">
      <div className="wb-bottom-meta">
        <span>{length} 字 · 预计 {estLabel}</span>
        {!valid && <span className="wb-inline-warn">标题至少 2 字且正文不能为空</span>}
      </div>
      <div className="wb-bottom-actions wb-narration-actions" role="group" aria-label="确认口播稿并选择讲述方式">
        {[
          ['ai_voice', '用 AI 配音'],
          ['uploaded_voice', '上传口播录音'],
          ['live_host', '上传口播视频'],
        ].filter(([mode]) => mode === (job.productionMode || 'ai_voice') ||
          (job.scenario && !job.recordingRevision && (!job.voiceFull || job.productionMode === 'uploaded_voice')))
          .map(([productionMode, label]) =>
            <button key={productionMode} type="button" disabled={locked || !valid}
              className={productionMode === (job.productionMode || 'ai_voice') ? 'primary' : 'secondary'}
              onClick={() => onAction('approve', {title, narration, productionMode})}>
              {label}
            </button>)}
      </div>
    </footer>}
  </section>;
}

export function PromptReview(props) {
  const {job} = props;
  const key = `video-factory.prompt.${job.id}`;
  const [editedPrompt, setPromptState] = useState(() => {
    try {
      const saved = localStorage.getItem(key);
      const legacyDefault = `把数据中的文章改编成约 45–90 秒中文知识短视频。
前一句用一个具体问题或事实吸引人。口播正文严格控制在 230–430 个字符（标点和换行也计入），4–8 段，段与段用换行分开。
保留文章原有的限定语和事实归属。口播不要编号、Markdown、URL 或画面指令。
如果附有上版或改稿意见，写出实际有区别的新版本。仅输出 {"title":"短标题","narration":"口播全文"}。`;
      return saved === legacyDefault ? null : saved;
    } catch {
      return null;
    }
  });
  // The first queued response has no prompt yet. Only a user edit takes precedence.
  const prompt = editedPrompt ?? job.scriptPrompt ?? job.defaultScriptPrompt ?? '';
  const setPrompt = useCallback(value => {
    setPromptState(value);
    try { localStorage.setItem(key, value); } catch {}
  }, [key]);

  return <ScriptEditorBody
    key={`${job.id}:${job.version}:${job.draftRevision || 0}:${job.draft ? 1 : 0}`}
    {...props} prompt={prompt} setPrompt={setPrompt}/>;
}
