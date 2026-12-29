import React, {useMemo, useState} from 'react';
import {describeJobState, resumeLabel} from './workflow';
import {UsageLink, duration} from './usage';
import {HistorySkeleton, Icon, useMinSkeleton} from './ui';

const filters = {all: '全部', review: '待审核', draft: '草稿', working: '制作中', completed: '已完成', other: '其他'};
const statuses = {
  review: '待审核',
  running: '制作中',
  queued: '排队中',
  paused: '已暂停',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};
const dateFormat = new Intl.DateTimeFormat('zh-CN', {year: 'numeric', month: '2-digit', day: '2-digit'});
const timeFormat = new Intl.DateTimeFormat('zh-CN', {hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});

function groupFor(status) {
  if (status === 'review' || status === 'completed') return status;
  return ['running', 'queued', 'paused'].includes(status) ? 'working' : 'other';
}

function HistoryArt() {
  return <svg className="wb-history-art" viewBox="0 0 440 310" fill="none" aria-hidden="true">
    <rect x="72" y="31" width="344" height="232" rx="18" fill="var(--accent-soft)" stroke="var(--accent-border)"/>
    <rect x="42" y="54" width="344" height="232" rx="18" fill="var(--surface)" stroke="var(--accent-border)" strokeWidth="1.5"/>
    <path d="M42 90h344" stroke="var(--edge)"/>
    <circle cx="63" cy="72" r="3" fill="var(--accent)"/>
    <circle cx="75" cy="72" r="3" fill="var(--accent-border)"/>
    <circle cx="87" cy="72" r="3" fill="var(--edge)"/>
    <rect x="60" y="106" width="183" height="107" rx="9" fill="var(--accent-soft)"/>
    <path d="M70 200v-15l49-37 31 21 52-36 32 24v43Z" fill="var(--accent-border)" fillOpacity=".55"/>
    <circle cx="151" cy="159" r="19" fill="var(--accent)"/>
    <path d="m147 151 13 8-13 8Z" fill="var(--surface)"/>
    <rect x="259" y="106" width="109" height="107" rx="9" fill="var(--surface-alt)" stroke="var(--edge-soft)"/>
    <path d="M273 128h80m-80 13h53m-53 15h68m-68 15h48m-48 15h61" stroke="var(--accent-border)" strokeWidth="3" strokeLinecap="round"/>
    <rect x="60" y="229" width="308" height="40" rx="7" fill="var(--surface-tint)"/>
    <rect x="68" y="235" width="94" height="12" rx="3" fill="var(--accent-border)"/>
    <rect x="165" y="235" width="69" height="12" rx="3" fill="var(--accent-soft)" stroke="var(--accent-border)"/>
    <rect x="237" y="235" width="77" height="12" rx="3" fill="var(--accent-soft)" stroke="var(--accent-border)"/>
    <path d="M70 257h12l5-3 6 5 6-6 6 4 6-2 6 3 6-5 6 4 6 1 6-3 6 2 6-1 6 2h13l6-4 6 6 6-5 6 3h14l5-4 6 5 6-7 6 5 6-2 6 3 6-4 6 3h16" stroke="var(--accent)" strokeOpacity=".65" strokeLinecap="round"/>
    <path d="M201 225v43" stroke="var(--accent)" strokeWidth="1.5"/>
    <circle cx="201" cy="225" r="3" fill="var(--accent)"/>
  </svg>;
}

function Cover({job, live}) {
  const [unavailable, setUnavailable] = useState(false);
  const showCover = job.status === 'completed' && (job.film || job.productionMode !== 'composition') && !unavailable;
  return <span className={`wb-history-cover${live ? ' is-live' : ''}`} aria-hidden="true">
    {showCover
      ? <img src={`/api/${job.film ? 'films' : 'jobs'}/${job.id}/cover.jpg?v=${job.coverRevision || job.version}`} loading="lazy" decoding="async"
          alt="" onError={() => setUnavailable(true)}/>
      : <span className="wb-history-cover-placeholder">
          <Icon name={live ? 'camera' : 'waveform'} size={19}/>
        </span>}
  </span>;
}

function HistoryRow({job, selected, onSelect, onTaskAction, onDelete, busy}) {
  const {status, createdAt} = job;
  const {detail, stageLabel, tone} = describeJobState(job);
  const live = job.productionMode === 'live_host';
  const active = status === 'running' || status === 'queued';
  const resume = !job.film && resumeLabel(job);
  const composition = job.productionMode === 'composition';
  const openLabel = composition && !job.film ? '继续编辑' : status === 'completed' ? '查看成片' : status === 'review' ? '去审核' : '查看项目';
  let host;
  try { host = job.url && new URL(job.url).hostname; } catch { /* Older sources may have no public URL. */ }
  const title = job.draft?.title || job.sourceTitle || host || '未命名项目';
  const modeLabel = job.film ? `Skill · v${job.number}` : composition ? (job.sourceType === 'idea' ? '创意动画' : '视频配乐')
    : ['article','script'].includes(job.stage) ? '口播稿'
    : live ? '真人口播' : job.productionMode === 'uploaded_voice' ? '口播音频' : 'AI 配音';
  const progress = active && typeof job.progress === 'number' ? Math.max(0, Math.min(100, job.progress)) : null;
  const note = status === 'review'
    ? job.filmStage || detail
    : active
      ? (job.pauseRequested ? '正在暂停' : [job.filmStage || stageLabel, progress !== null && `${progress}%`].filter(Boolean).join(' · '))
      : status === 'completed' ? '' : stageLabel;
  const date = createdAt ? new Date(createdAt) : null;
  const validDate = date && Number.isFinite(date.getTime());
  const elapsedText = job.usage
    ? (job.usage.legacy && !job.usage.processing ? '未记录' : duration(job.usage.processing))
    : '—';

  return <li className={`wb-history-card${selected ? ' is-current' : ''}`}>
    <button
      type="button"
      className="wb-history-card-main"
      aria-current={selected ? 'true' : undefined}
      onClick={() => onSelect(job.id)}
    >
      <Cover key={job.version} job={job} live={live}/>
      <span className="wb-history-copy">
        <span className="wb-history-title">
          <strong title={title}>{title}</strong>
          {selected && <span className="wb-history-current">当前</span>}
        </span>
        <span className="wb-history-specs">
          <span className={`wb-spec-badge${live ? ' is-live' : ''}`}>{modeLabel}</span>
          {job.referenceProfile?.name && (
            <span className="wb-spec-badge is-ref" title={job.referenceProfile.name}>
              {job.referenceProfile.name}
            </span>
          )}
          {host && <span className="wb-spec-source" title={host}>{host}</span>}
        </span>
      </span>
    </button>

    <div className="wb-history-status">
      <div className="wb-history-status-top">
        <span className={`wb-history-state tone-${tone}`}>{composition && !job.film && status === 'review' ? '草稿' : statuses[status] || stageLabel}</span>
      </div>
      {note && <span className="wb-history-note" title={note}>{note}</span>}
      {progress !== null && (
        <span className="wb-history-progress" aria-hidden="true">
          <i style={{width: `${progress}%`}}/>
        </span>
      )}
    </div>

    <div className="wb-history-cost wb-mono">
      <span>{elapsedText}</span>
    </div>

    {validDate ? (
      <time dateTime={date.toISOString()} className="wb-history-time wb-mono">
        <span>{dateFormat.format(date)}</span>
        <span className="wb-history-clock">{timeFormat.format(date)}</span>
      </time>
    ) : (
      <span className="wb-history-time wb-mono">—</span>
    )}

    <div className="wb-history-actions">
      {resume ? (
        <button
          type="button"
          disabled={busy}
          className="wb-history-open wb-history-resume"
          title={job.stage === 'final' ? '使用已确认的时间线，从头渲染全片' : '从当前步骤继续制作'}
          onClick={() => onTaskAction(job, 'resume')}
        >
          {resume}
        </button>
      ) : (
        <button
          type="button"
          className={`wb-history-open${status === 'review' ? ' is-primary-hint' : ''}`}
          onClick={() => onSelect(job.id)}
        >
          {openLabel}
        </button>
      )}
      <UsageLink item={job}>用量</UsageLink>
      {active && composition ? null : active ? (
        <button
          type="button"
          className="wb-history-act-btn"
          disabled={busy || job.pauseRequested}
          onClick={() => onTaskAction(job, 'pause')}
        >
          暂停
        </button>
      ) : (
        <button
          type="button"
          className="wb-history-delete"
          disabled={busy}
          aria-label="删除"
          title={`删除「${title}」`}
          onClick={() => onDelete(job)}
        >
          <Icon name="trash" size={15}/>
        </button>
      )}
    </div>
  </li>;
}

export function HistoryView({jobs, listState, selectedId, onSelect, onNewVideo, hasInput, onTaskAction, onDelete, busy}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const showSkeleton = useMinSkeleton(listState === 'loading', undefined, {enter: listState !== 'offline'});

  const groups = useMemo(() => {
    const result = {review: [], draft: [], working: [], completed: [], other: []};
    const archived = [];
    for (const job of jobs) {
      const group = job.productionMode === 'composition' && job.status === 'review' ? 'draft' : groupFor(job.status);
      result[group].push(job);
      if (group === 'completed' || group === 'other') archived.push(job);
    }
    return {...result, all: [...result.review, ...result.draft, ...result.working, ...archived]};
  }, [jobs]);

  const q = query.trim().toLocaleLowerCase();
  const visible = useMemo(() => !q ? groups[filter] : groups[filter].filter(job =>
    [
      job.draft?.title,
      job.sourceTitle,
      job.film ? `Skill · v${job.number}` : undefined,
      job.url,
      job.referenceProfile?.name,
      statuses[job.status],
      job.productionMode === 'composition' ? '创意动画 视频配乐' : job.productionMode === 'live_host' ? '真人口播'
        : job.productionMode === 'uploaded_voice' ? '口播音频' : 'AI 配音',
    ].some(value => value?.toLocaleLowerCase().includes(q))
  ), [groups, filter, q]);

  if (showSkeleton && listState !== 'offline') {
    return <section className="wb-workspace wb-page" aria-label="项目管理">
      <HistorySkeleton/>
    </section>;
  }

  if (!jobs.length) {
    return <section className="wb-workspace wb-page wb-history-workspace is-empty" aria-label="项目管理">
      {listState === 'ready' ? (
        <div className="wb-history-empty is-first-project">
          <div className="wb-history-empty-copy">
            <h2>还没有视频项目</h2>
            <p>{hasInput ? '回到创作页，继续使用已填写的内容。' : '从创意、文章、稿件或一段已有视频开始。'}</p>
          </div>
          <HistoryArt/>
        </div>
      ) : (
        <p role="status" className="wb-muted-copy">暂时无法读取项目列表</p>
      )}
    </section>;
  }

  return <section className="wb-workspace wb-page wb-history-workspace" aria-label="项目管理">
    <div className="wb-history-panel">
      <div className="wb-history-toolbar">
        <div className="wb-history-filters" role="group" aria-label="按状态筛选">
          {Object.entries(filters).map(([id, label]) => (!['other','draft'].includes(id) || groups[id].length > 0 || filter === id) ? (
            <button
              key={id}
              type="button"
              aria-label={label}
              aria-pressed={filter === id}
              onClick={() => setFilter(id)}
            >
              <span>{label}</span>
              <em className="wb-filter-badge wb-mono" aria-hidden="true">{groups[id].length}</em>
            </button>
          ) : null)}
        </div>

        <div className="wb-history-toolbar-right">
          <div className="wb-history-search">
            <Icon name="search" size={15}/>
            <input
              aria-label="搜索任务"
              value={query}
              onChange={event => setQuery(event.target.value)}
              placeholder="搜索标题、风格或来源"
              onKeyDown={event => { if (event.key === 'Escape') setQuery(''); }}
            />
            {query && (
              <button type="button" aria-label="清空搜索" onClick={() => setQuery('')}>
                <Icon name="close" size={14}/>
              </button>
            )}
          </div>
          <button type="button" className="primary wb-history-create-btn" disabled={busy} onClick={onNewVideo}>
            {hasInput ? '继续创作' : '新建项目'}
          </button>
        </div>
      </div>

      {visible.length ? <>
        <div className="wb-history-columns" aria-hidden="true">
          <span>视频项目</span>
          <span>状态</span>
          <span className="is-right">耗时</span>
          <span className="is-right">创建时间</span>
          <span className="is-right">操作</span>
        </div>
        <ul className="wb-history-list">
          {visible.map(job => (
            <HistoryRow
              key={job.id}
              job={job}
              selected={job.id === selectedId}
              onSelect={onSelect}
              onTaskAction={onTaskAction}
              onDelete={onDelete}
              busy={busy}
            />
          ))}
        </ul>
      </> : (
        <div className="wb-history-empty is-filtered">
          <span className="wb-history-find"><Icon name={q ? 'search' : 'history'} size={24}/></span>
          <h2 role="status">{q ? '没有匹配的任务' : `暂无${filters[filter]}任务`}</h2>
          <button type="button" className="secondary" onClick={() => { setFilter('all'); setQuery(''); }}>
            重置筛选
          </button>
        </div>
      )}
    </div>
  </section>;
}
