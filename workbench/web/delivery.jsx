import React, {useEffect, useState} from 'react';
import {UsageLink, duration} from './usage';
import {CoverDesigner} from './cover-designer';
import {DeliverySkeleton, useMinSkeleton} from './ui';
import {formatDurationLabel} from './timeline-math.mjs';
import {ProjectRestyle} from './video-styles';
import {StyleReview} from './shot-direction';

export function Delivery({job, request, onRewind, busy, imageService, onOpenModelSettings, styleOptions, onAction, actionError}) {
  const media = `/api/jobs/${job.id}/`;
  const player = React.useRef(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [copyTitle, setCopyTitle] = useState('');
  const [copyDesc, setCopyDesc] = useState('');
  const [copyTags, setCopyTags] = useState('');
  const [notice, setNotice] = useState('');
  const [coverOpen, setCoverOpen] = useState(false);
  const showSkeleton = useMinSkeleton(!result && !error);
  const coverUrl = result?.cover ? media + `cover.jpg?v=${result.coverRevision}` : null;

  useEffect(() => {
    const controller = new AbortController();
    setResult(null);
    setError('');
    request(media + 'publication', null, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      setResult(data);
      setCopyTitle(data.copy?.title || '');
      setCopyDesc(data.copy?.description || '');
      setCopyTags((data.copy?.tags || []).map(tag => '#' + tag).join(' '));
    }).catch(err => {
      if (!controller.signal.aborted) setError(err.message);
    });
    return () => controller.abort();
  }, [media, request, attempt]);

  async function copyAll() {
    const full = [copyTitle, copyDesc, copyTags].filter(Boolean).join('\n\n');
    try {
      await navigator.clipboard.writeText(full);
      setNotice('已复制全部发布文案到剪贴板');
    } catch {
      setNotice('无法访问剪贴板，请选中文案手动复制。');
    }
  }

  return <section className="wb-workspace wb-delivery-workspace" id="task-review" aria-labelledby="delivery-title">
    <div className="wb-three-col wb-delivery-grid">
      {/* Left: Final MP4 only — single authoritative player */}
      <div className="wb-monitor-column wb-delivery-player-col">
        <div className="wb-monitor-bar">
          <div className="wb-monitor-meta">
            <span className="wb-monitor-badge is-done">成片已交付</span>
            <span className="wb-monitor-shot-label">最终导出文件 · final.mp4</span>
          </div>
          {result?.video && <span className="wb-mono wb-monitor-tc">
            {result.video.width}×{result.video.height} · {formatDurationLabel(result.video.duration)}
          </span>}
        </div>
        <div className="wb-monitor-well">
          <div className="wb-monitor-frame wb-delivery-video-frame"
            style={{'--monitor-ratio': (result?.video?.width || job.timeline?.width || 1080) /
              (result?.video?.height || job.timeline?.height || 1920)}}>
            <video
              controls
              preload="metadata"
              playsInline
              aria-label="预览最终成片"
              ref={player}
              src={media + 'final.mp4'}
              poster={coverUrl || undefined}
            />
          </div>
        </div>
      </div>

      {/* Center: Specs & Downloads */}
      <div className="wb-pane wb-pane-center wb-delivery-specs">
        <div className="wb-pane-header">
          <span className="wb-pane-title">成片参数与下载</span>
          <span className="wb-pill wb-pill-done">已完成</span>
        </div>
        <div className="wb-delivery-intro">
          <h2 id="delivery-title" className="wb-delivery-heading">
            {job.draft?.title || job.sourceTitle || '最终成片'}
          </h2>
          <UsageLink item={job}>项目用量 · {duration(job.usage?.processing)}</UsageLink>
        </div>

        <StyleReview review={job.timeline?.styleReview} onSelect={index => {
          const scene = job.timeline.scenes[index];
          if (player.current && scene) {
            player.current.pause();
            player.current.currentTime = scene.start / job.timeline.fps;
          }
        }}/>
        {!error && (showSkeleton || !result) && <DeliverySkeleton/>}
        {error && <div className="wb-inline-alert" role="alert">
          <span>{error}</span>
          <button type="button" className="text-button" onClick={() => setAttempt(n => n + 1)}>重试</button>
        </div>}

        {!showSkeleton && result && <dl className="wb-fact-grid wb-delivery-facts">
          <div><dt>成片时长</dt><dd className="wb-mono">{formatDurationLabel(result.video.duration)}</dd></div>
          <div><dt>分辨率</dt><dd className="wb-mono">{result.video.width} × {result.video.height}</dd></div>
          <div><dt>镜头数量</dt><dd className="wb-mono">{result.video.sceneCount == null ? '未记录' : `${result.video.sceneCount} 个`}</dd></div>
        </dl>}

        <div className="wb-delivery-downloads">
          <a className="secondary" href={media + 'subtitles.srt?download=1'}>下载字幕（SRT）</a>
          <a className="primary" href={media + 'final.mp4?download=1'}>下载成片（MP4）</a>
        </div>

        {result && <section className="wb-cover-summary" aria-label="发布封面">
          {coverUrl && <img src={coverUrl} alt=""/>}
          <div>
            <h3>发布封面</h3>
            <p>{
              Object.keys(result.coverVariants).length
                ? Object.keys(result.coverFormats).filter(id => result.coverVariants[id])
                    .map(id => `${result.coverFormats[id].label} ${result.coverFormats[id].ratio}`).join(' · ')
                : result.coverKind === 'custom' ? '已有封面' : result.cover ? '成片抽帧' : '尚未生成'
            }</p>
          </div>
          <div className="wb-cover-summary-actions">
            <button className="secondary" type="button" disabled={busy} onClick={() => setCoverOpen(true)}>定制封面</button>
            {coverUrl && <a className="text-button" href={media + 'cover.jpg?download=1'}>下载当前封面</a>}
            {Object.keys(result.coverVariants).map(id => <a className="text-button" key={id}
              href={media + 'cover-' + id + '.jpg?download=1'}>下载{result.coverFormats[id].label}</a>)}
          </div>
        </section>}

        {onRewind && <div className="wb-delivery-revisions">
          <div className="wb-secondary-buttons">
            {job.scenario && <ProjectRestyle {...{job, styleOptions, onAction, actionError}} disabled={busy}/>}
            <button type="button" className="secondary" disabled={busy} onClick={() => onRewind('style')}>返回分镜修改</button>
            <button type="button" className="secondary" disabled={busy}
              onClick={() => onRewind(job.sourceType === 'recording' ? 'recording' : 'script')}>
              {job.sourceType === 'recording' ? '返回校对实录' : '退回改稿'}
            </button>
          </div>
        </div>}
      </div>

      {/* Right: Editable Publish Copy */}
      <aside className="wb-pane wb-pane-right wb-delivery-copy" aria-labelledby="publish-title">
        <div className="wb-pane-header">
          <span className="wb-pane-title" id="publish-title">发布文案</span>
        </div>
        {result && <div className="wb-form-stack">
          <label className="wb-field">
            <span>发布标题</span>
            <input value={copyTitle} onChange={event => {setCopyTitle(event.target.value); setNotice('');}}/>
          </label>
          <label className="wb-field">
            <span>视频简介</span>
            <textarea rows={7} value={copyDesc} onChange={event => {setCopyDesc(event.target.value); setNotice('');}}/>
          </label>
          <label className="wb-field">
            <span>话题标签</span>
            <input value={copyTags} onChange={event => {setCopyTags(event.target.value); setNotice('');}}/>
          </label>
        </div>}
      </aside>
    </div>

    {result && <CoverDesigner open={coverOpen} onClose={() => setCoverOpen(false)}
      basePath={`/api/jobs/${job.id}`} source={{version: job.version}} assets={job.evidence}
      result={result} service={imageService || result.imageService}
      onGenerated={cover => setResult(previous => ({...previous, ...cover}))}
      onOpenModelSettings={onOpenModelSettings}/>}

    <footer className="wb-bottom-bar">
      <div className="wb-bottom-meta">
        {notice && <span className="wb-save-ok" role="status">{notice}</span>}
      </div>
      <div className="wb-bottom-actions">
        <button type="button" className="primary" disabled={!result} onClick={copyAll}>复制全部发布文案</button>
      </div>
    </footer>

  </section>;
}
