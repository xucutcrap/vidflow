import React, {useEffect, useState} from 'react';

export const STAGES = [
  ['source', '来源'],
  ['script', '口播'],
  ['voice', '配音'],
  ['storyboard', '分镜'],
  ['preview', '审片'],
  ['final', '交付'],
];

const SUBSTAGE_LABELS = {
  article: '读取来源',
  script: '生成口播',
  voice: '配音处理',
  recording: '录制',
  storyboard: '设计分镜',
  preview: '全片审片',
  final: '导出全片',
};

const STORYBOARD_PHASE_LABELS = {
  text_setup: '分镜准备',
  text_generating: '正在生成分镜',
  text_review: '分镜编辑',
  key_setup: '选择关键镜头',
  sample_generating: '正在制作关键镜头',
  sample_review: '关键镜头待审核',
  visual_generating: '制作全片动画',
  scene_redo: '单镜重做',
  style: '选择画风',
  complete: '分镜已完成',
};

export function resumeLabel(job) {
  if (!job.canResume || !['paused', 'cancelled'].includes(job.status)) return '';
  return job.stage === 'final' ? '重新导出' : '继续制作';
}

export function storyboardConnectionError(job) {
  if (job.stage !== 'storyboard' || job.storyboardPhase !== 'text_generating' || job.status !== 'failed') return '';
  if (!/模型.*(网络连接中断|连接超时|connect timeout)/i.test(job.error || '')) return '';
  return /超时|timed?\s*out/i.test(job.error)
    ? '连接分镜模型超时，请检查网络或代理后重试。'
    : '无法连接分镜模型，请检查网络或代理后重试。';
}

export function describeJobState(job) {
  if (!job) return {stageLabel: '新建', detail: '等待输入来源', tone: 'idle'};
  if (job.stage === 'composition') return {stageLabel: '视频编辑', detail: job.progressText || '可继续编辑',
    tone: job.status === 'completed' ? 'done' : job.status === 'failed' ? 'failed' : 'review'};
  if (job.status === 'completed') return {stageLabel: '交付', detail: '成片已交付', tone: 'done'};
  if (job.status === 'failed') {
    return {stageLabel: SUBSTAGE_LABELS[job.stage] || '任务', detail: '执行失败，可重试', tone: 'failed'};
  }
  if (job.status === 'cancelled') return {stageLabel: SUBSTAGE_LABELS[job.stage] || '任务', detail: '已取消', tone: 'cancelled'};
  if (job.status === 'paused') return {stageLabel: SUBSTAGE_LABELS[job.stage] || '任务', detail: '已暂停', tone: 'paused'};
  if (job.status === 'queued') {
    const sub = job.stage === 'storyboard' && job.storyboardPhase ? STORYBOARD_PHASE_LABELS[job.storyboardPhase] : SUBSTAGE_LABELS[job.stage];
    return {stageLabel: sub || '排队中', detail: '排队等待执行', tone: 'queued'};
  }
  if (job.status === 'running') {
    if (job.progressText) return {stageLabel: SUBSTAGE_LABELS[job.stage] || '制作中', detail: job.progressText, tone: 'running'};
    if (job.stage === 'recording') {
      if (job.recordingPhase === 'analyzing') return {stageLabel: '录制', detail: '正在本机抠像与追踪手势', tone: 'running'};
      return {stageLabel: '录制', detail: job.recordingPhase === 'preparing' ? '正在预检视频并增强人声' : '正在本机识别讲述内容', tone: 'running'};
    }
    if (job.stage === 'voice') {
      if (job.productionMode === 'uploaded_voice') return {stageLabel: '配音', detail: '正在处理口播录音', tone: 'running'};
      return {stageLabel: '配音', detail: job.voiceState === 'generating' ? '正在合成完整配音' : '正在生成试听片段', tone: 'running'};
    }
    if (job.stage === 'storyboard' && job.storyboardPhase) {
      return {stageLabel: '分镜', detail: STORYBOARD_PHASE_LABELS[job.storyboardPhase] || '正在设计分镜', tone: 'running'};
    }
    if (job.stage === 'final') {
      return {stageLabel: '交付', detail: typeof job.progress === 'number' ? `正在导出成片 ${job.progress}%` : '正在终检并导出成片', tone: 'running'};
    }
    return {stageLabel: SUBSTAGE_LABELS[job.stage] || '制作中', detail: `${SUBSTAGE_LABELS[job.stage] || '制作'}进行中`, tone: 'running'};
  }
  // review status
  if (job.stage === 'article') return {stageLabel: '口播', detail: '待生成口播稿', tone: 'review'};
  if (job.stage === 'script') return {stageLabel: '口播', detail: '口播稿待确认', tone: 'review'};
  if (job.stage === 'voice') {
    if (job.productionMode === 'uploaded_voice') {
      if (job.sourceType === 'audio') {
        return {stageLabel: '口播', detail: job.voiceState === 'full_ready' ? '待核对口播文字' : '待上传口播音频', tone: 'review'};
      }
      return {stageLabel: '配音', detail: job.voiceState === 'full_ready' ? '口播录音待确认' : '待上传口播录音', tone: 'review'};
    }
    const detail = job.voiceState === 'full_ready' ? '完整配音待确认' : job.voiceState === 'preview_ready' ? '试听已就绪' : '待试听配音';
    return {stageLabel: '配音', detail, tone: 'review'};
  }
  if (job.stage === 'recording') {
    const detail = {awaiting_upload: '待导入口播视频', ready_to_transcribe: '待识别讲述内容', transcript_review: '待核对口播文字'}[job.recordingPhase];
    return {stageLabel: '录制', detail: detail || '准备口播视频', tone: 'review'};
  }
  if (job.stage === 'storyboard') {
    const detail = STORYBOARD_PHASE_LABELS[job.storyboardPhase] || (job.scenario ? '分镜待审核' : '画风待确认');
    return {stageLabel: '分镜', detail, tone: 'review'};
  }
  if (job.stage === 'preview') return {stageLabel: '审片', detail: '全片待审核', tone: 'review'};
  return {stageLabel: SUBSTAGE_LABELS[job.stage] || '任务', detail: '等待确认', tone: 'review'};
}

function stageIndexOf(job, chooseStyle, stages) {
  if (!job) return 0;
  const step = chooseStyle && job.stage === 'script' && job.status === 'review' ? 'storyboard'
    : job.stage === 'article' ? (job.status === 'review' ? 'script' : 'source') : job.stage;
  const idx = stages.findIndex(([id]) => id === step);
  return idx >= 0 ? idx : 0;
}

function stageState(index, current, status) {
  if (status === 'completed' || index < current) return 'done';
  if (index === current) return status;
  return 'idle';
}

function formatElapsed(seconds) {
  const total = Math.max(1, Math.round(seconds));
  if (total < 60) return `${total}s`;
  return `${Math.floor(total / 60)}m ${String(total % 60).padStart(2, '0')}s`;
}

export function StageNav({
  job,
  productionMode = 'ai_voice',
  sourceType,
  viewing,
  onView,
  onRetry,
  onResume,
  onPause,
  onCancel,
  onToggleLog,
  logOpen,
  busy,
  averages = {},
  chooseStyle = false,
}) {
  const status = job?.status;
  const resume = job && resumeLabel(job);
  const recording = (job ? job.sourceType : sourceType) === 'recording';
  const live = (job ? job.productionMode : productionMode) === 'live_host';
  const stages = live ? STAGES.slice(recording ? 2 : 0).map(stage =>
    stage[0] === 'voice' ? ['recording', recording ? '核对口播' : '录制'] : stage) :
    job?.sourceType === 'audio' ? [['voice', '核对口播'], ...STAGES.slice(3)] :
    STAGES.map(stage => stage[0] === 'voice' && ['article', 'script'].includes(job?.stage) ? ['voice','讲述方式'] : stage);
  const current = stageIndexOf(job, chooseStyle, stages);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (status !== 'running') return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [status, job?.stageStartedAt]);

  const elapsed = job?.stageStartedAt ? Math.max(0, (now - job.stageStartedAt) / 1000) : null;
  const average = averages[job?.stage];
  // The historical storyboard average includes planning and all shots, even
  // when the current run is resuming just one unfinished shot.
  const remaining = job?.storyboardPhase !== 'visual_generating' && typeof average === 'number' && elapsed !== null
    ? Math.max(0, average - elapsed) : null;
  const stateDesc = describeJobState(job);
  const showBanner = !!job && (
    ['running', 'queued', 'paused', 'failed', 'cancelled'].includes(status) || !!viewing
  );

  return <div className="wb-stagebar-wrap">
    <nav className="wb-stagebar" aria-label="制作阶段" data-workflow-status={status || 'new'}>
      <ol className="wb-stage-list">
        {stages.map(([id, label], index) => {
          const state = !job
            ? (index === 0 ? 'review' : 'idle')
            : chooseStyle && id === 'voice'
              ? 'idle'
              : chooseStyle && index === current
                ? 'review'
                : stageState(index, current, status);
          const isCurrent = !!job && index === current && status !== 'completed';
          const isCompletedFinal = status === 'completed' && id === 'final';
          const available = !!job && (state === 'done' || (index === current && !chooseStyle));
          const isViewing = viewing === id;
          const isActiveTab = isViewing || (!viewing && (index === current || isCompletedFinal));

          return <li key={id} className="wb-stage-item" data-state={state}>
            <button
              type="button"
              className={`wb-stage-btn${isActiveTab ? ' is-active' : ''}${isViewing ? ' is-lookback' : ''}${isCurrent ? ' is-current-step' : ''}`}
              disabled={!available || busy}
              aria-current={isCurrent || (!job && index === 0) ? 'step' : undefined}
              aria-pressed={isActiveTab}
              onClick={() => available && onView(id, index === current || isCompletedFinal)}>
              <span className="wb-stage-idx wb-mono" aria-hidden="true">
                {state === 'done' ? '✓' : index + 1}
              </span>
              <span className="wb-stage-label">{label}</span>
            </button>
          </li>;
        })}
      </ol>

      {job && <div className="wb-stagebar-right">
        {!showBanner && <>
          <span className={`wb-state-dot tone-${stateDesc.tone}`} aria-hidden="true"/>
          <span className="wb-stagebar-status">{stateDesc.detail}</span>
        </>}
        <button type="button" className={`wb-ghost-btn${logOpen ? ' is-active' : ''}`}
          aria-expanded={logOpen} onClick={onToggleLog}>日志</button>
      </div>}
    </nav>

    {showBanner && <div className={`wb-ops-strip tone-${viewing ? 'lookback' : stateDesc.tone}`}
      role={status === 'failed' ? 'alert' : 'status'}>
      <div className="wb-ops-copy">
        {viewing ? <>
          <strong>回看「{stages.find(([id]) => id === viewing)?.[1] || viewing}」</strong>
        </> : status === 'running' ? <>
          <strong>{stateDesc.detail}</strong>
          {typeof job.progress === 'number' && <span className="wb-ops-progress">
            <progress max="100" value={job.progress} aria-label="当前步骤进度"/>
            <span className="wb-mono">{job.progress}%</span>
          </span>}
          {elapsed !== null && <span className="wb-mono">已用 {formatElapsed(elapsed)}</span>}
          {remaining !== null && remaining > 1 && <span className="wb-mono">预计还需 {formatElapsed(remaining)}</span>}
          {job.pauseRequested && <span>正在暂停…</span>}
          {job.cancelRequested && <span>正在停止当前步骤…</span>}
        </> : status === 'queued' ? <>
          <strong>已加入队列 · {stateDesc.stageLabel}</strong>
        </> : resume && job.stage === 'final' ? <>
          <strong>{status === 'paused' ? '导出已暂停' : '导出已取消'}</strong>
          <span>已保留审片结果，重新导出将从头渲染。</span>
        </> : status === 'paused' ? <>
          <strong>任务已暂停</strong>
          {job.storyboardPhase === 'visual_generating' && job.savedShots &&
            <span>已保存 {job.savedShots.count}/{job.savedShots.total} 镜</span>}
        </> : status === 'failed' ? <>
          <strong>当前步骤未完成</strong>
          <span>{storyboardConnectionError(job) || job.error || '这一步未能完成，请查看日志后重试。'}</span>
          {job.storyboardPhase === 'visual_generating' && job.savedShots &&
            <span>已保存 {job.savedShots.count}/{job.savedShots.total} 镜，重试时会复用。</span>}
        </> : <>
          <strong>任务已取消</strong>
          <span>{job.storyboardPhase === 'visual_generating' && job.savedShots
            ? `已保存 ${job.savedShots.count}/${job.savedShots.total} 镜，可以继续制作。`
            : '项目文件已保留。'}</span>
        </>}
      </div>

      <div className="wb-ops-actions">
        {viewing && <button type="button" className="secondary wb-btn-sm" onClick={() => onView(null, true)}>返回当前阶段</button>}
        {!viewing && ['queued', 'running'].includes(status) && <>
          <button type="button" className="secondary wb-btn-sm" disabled={busy || job.pauseRequested} onClick={onPause}>暂停</button>
          <button type="button" className="secondary wb-btn-sm" disabled={busy || job.cancelRequested} onClick={onCancel}>取消</button>
        </>}
        {!viewing && resume &&
          <button type="button" className="primary wb-btn-sm" disabled={busy} onClick={onResume}>{resume}</button>}
        {!viewing && status === 'failed' && <button type="button" className="primary wb-btn-sm" disabled={busy} onClick={onRetry}>重试此步骤</button>}
      </div>
    </div>}
  </div>;
}
