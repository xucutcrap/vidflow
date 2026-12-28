import React, {useEffect, useState} from 'react';
import {UsageLink, duration} from './usage';
import {Modal} from 'antd';
import {DeliverySkeleton, ModelSettingsLink, useMinSkeleton} from './ui';
import {formatDurationLabel} from './timeline-math.mjs';
import {ProjectRestyle} from './video-styles';
import {StyleReview} from './shot-direction';

const COVER_IMAGE_TYPES = '.jpg,.jpeg,.png,.webp';
const MAX_COVER_MATERIALS = 4;

function readCoverImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({name: file.name, data: reader.result.split(',')[1]});
    reader.onerror = () => reject(new Error('无法读取图片，请重新选择。'));
    reader.readAsDataURL(file);
  });
}

function MaterialPreview({file, onRemove}) {
  const [url, setUrl] = useState('');

  useEffect(() => {
    const previewUrl = URL.createObjectURL(file);
    setUrl(previewUrl);
    return () => URL.revokeObjectURL(previewUrl);
  }, [file]);

  return <li className="wb-cover-material-tile">
    <div className="wb-cover-material-image">
      {url && <img src={url} alt=""/>}
      <button type="button" className="wb-cover-material-remove" aria-label={`移除 ${file.name}`}
        onClick={onRemove}>×</button>
    </div>
    <span title={file.name}>{file.name}</span>
  </li>;
}

function CoverDesigner({open, onClose, job, result, service, request, onGenerated, onOpenModelSettings}) {
  const [format, setFormat] = useState(() => result.coverFormat ||
    (result.video.height > result.video.width ? 'portrait' : 'landscape'));
  const [reference, setReference] = useState(null);
  const [referenceUrl, setReferenceUrl] = useState('');
  const [materials, setMaterials] = useState([]);
  const [assetIds, setAssetIds] = useState([]);
  const [notes, setNotes] = useState('');
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const jobAssets = job.evidence || [];
  const count = assetIds.length + materials.length;
  const dimensions = result.coverFormats[format];
  const revision = result.coverVariants[format];
  const media = `/api/jobs/${job.id}/cover-${format}.jpg`;
  const preview = revision ? `${media}?v=${revision}` : null;

  useEffect(() => {
    if (!reference) return;
    const url = URL.createObjectURL(reference);
    setReferenceUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [reference]);

  function addMaterials(event) {
    const added = Array.from(event.target.files);
    event.target.value = '';
    if (added.length + count > MAX_COVER_MATERIALS) {
      setError('最多使用 4 份补充素材。');
      return;
    }
    setMaterials([...materials, ...added.map(file => ({id: crypto.randomUUID(), file}))]);
    setError('');
  }

  async function submit(event) {
    event.preventDefault();
    if (!reference || generating || !service?.ready) return;
    setError('');
    setNotice('');
    const files = [reference, ...materials.map(material => material.file)];
    if (files.some(file => !file.size || file.size > 6 * 1024 * 1024)) {
      setError('请上传非空图片，每张最大 6 MB。');
      return;
    }
    if (files.reduce((total, file) => total + file.size, 0) > 12 * 1024 * 1024) {
      setError('上传图片的总大小不能超过 12 MB。');
      return;
    }
    setGenerating(true);
    try {
      const [style, ...images] = await Promise.all(files.map(readCoverImage));
      const cover = await request(`/api/jobs/${job.id}/cover`, {
        version: job.version, format, reference: style, materials: images, assetIds, notes,
      });
      onGenerated(cover);
      setNotice(`抖音${dimensions.label}封面已保存。`);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setGenerating(false);
    }
  }

  return <Modal open={open} title="定制抖音封面" width={780} footer={null}
    onCancel={onClose} closable={!generating} maskClosable={!generating} keyboard={!generating}>
    <form className="wb-cover-editor" onSubmit={submit}>
      <div className="wb-cover-editor-grid">
        <section className="wb-cover-preview" aria-label="输出预览" aria-busy={generating}>
          <div className={`wb-cover-canvas is-${format}`} style={{aspectRatio: `${dimensions.width} / ${dimensions.height}`}}>
            {preview ? <img src={preview} alt={`抖音${dimensions.label}封面`}/> :
              <span>{generating ? '正在生成封面…' : '封面预览'}</span>}
          </div>
          <div className="wb-cover-preview-meta">
            <span>抖音{dimensions.label} · {dimensions.width} × {dimensions.height}</span>
            {preview && <a href={media + '?download=1'} className="text-button">下载 JPG</a>}
          </div>
        </section>

        <fieldset className="wb-cover-controls" disabled={generating}>
          <div className="wb-field">
            <span id="cover-format-label">封面规格</span>
            <div className="wb-cover-formats" role="group" aria-labelledby="cover-format-label">
              {Object.entries(result.coverFormats).map(([id, option]) =>
                <button type="button" key={id} aria-pressed={id === format}
                  onClick={() => { setFormat(id); setNotice(''); setError(''); }}>
                  <span>{option.label} <b>{option.ratio}</b></span>
                  {result.coverVariants[id] && <small>已生成</small>}
                </button>
              )}
            </div>
          </div>
          <label className="wb-cover-upload">
            {reference && referenceUrl && <img src={referenceUrl} alt=""/>}
            <span>
              <strong>{reference ? '更换风格参考图' : '上传风格参考图'}</strong>
              <small>{reference?.name || 'PNG、JPG、WebP · 单张最多 6 MB'}</small>
            </span>
            <input type="file" accept={COVER_IMAGE_TYPES}
              onChange={event => {
                if (event.target.files[0]) setReference(event.target.files[0]);
                event.target.value = '';
                setError('');
              }}/>
          </label>
          <section className="wb-cover-materials" aria-labelledby="cover-materials-label">
            <div className="wb-cover-materials-head">
              <h3 className="wb-field-label" id="cover-materials-label">补充素材 <span>{count}/{MAX_COVER_MATERIALS}</span></h3>
              <label className="wb-cover-upload wb-cover-upload-small" aria-disabled={count >= MAX_COVER_MATERIALS}>
                <strong>添加图片</strong>
                <input type="file" accept={COVER_IMAGE_TYPES} multiple disabled={count >= MAX_COVER_MATERIALS} onChange={addMaterials}/>
              </label>
            </div>
            {materials.length > 0 && <ul className="wb-cover-material-gallery" aria-label="已添加的图片">
              {materials.map(({id, file}) => <MaterialPreview key={id} file={file}
                onRemove={() => {
                  setMaterials(materials.filter(material => material.id !== id));
                  setError('');
                }}/>)}
            </ul>}
            {jobAssets.length > 0 && <details className="wb-cover-material-library">
              <summary>从任务素材库选择{assetIds.length > 0 && `（已选 ${assetIds.length}）`}</summary>
              <div className="wb-cover-materials-body">
                {jobAssets.map(asset => {
                  const checked = assetIds.includes(asset.id);
                  return <label className="wb-cover-asset" key={asset.id}>
                    <input type="checkbox" checked={checked} disabled={!checked && count >= MAX_COVER_MATERIALS}
                      onChange={event => {
                        setAssetIds(event.target.checked ? [...assetIds, asset.id] : assetIds.filter(id => id !== asset.id));
                        setError('');
                      }}/>
                    <span>{asset.name}</span>
                  </label>;
                })}
              </div>
            </details>}
          </section>
          <label className="wb-field">
            <span>封面要求（选填）</span>
            <textarea rows={2} maxLength={500} value={notes} onChange={event => setNotes(event.target.value)}
              placeholder="例如：标题用「Agent 说修好了，为什么还会坏？」"/>
          </label>
        </fieldset>
      </div>
      {error && <p className="wb-inline-alert" role="alert">{error}</p>}
      {(generating || notice) && <p className="wb-status-note" role="status">
        {generating ? '正在生成封面…' : notice}
      </p>}
      <div className="wb-cover-footer">
        {service?.ready && <p className="wb-muted-copy">
          参考图、素材和成片内容将发送给 {service.host}
        </p>}
        <ModelSettingsLink label="封面模型" model={service?.ready ? service.model : ''} onClick={onOpenModelSettings}/>
        <button className="primary" type="submit" disabled={!reference || !service?.ready || generating}>
          {generating ? '生成中…' : revision ? '重新生成' : '生成封面'}
        </button>
      </div>
    </form>
  </Modal>;
}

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
      job={job} result={result} service={imageService || result.imageService} request={request}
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
