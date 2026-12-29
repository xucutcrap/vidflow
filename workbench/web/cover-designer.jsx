import React, {useEffect, useRef, useState} from 'react';
import {Modal} from 'antd';
import {ModelSettingsLink} from './ui';
import {request} from './api';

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

export function CoverDesigner({open, onClose, basePath, source, assets = [], result, service, onGenerated, onOpenModelSettings}) {
  const nextMaterialId = useRef(0);
  const previewPane = useRef(null);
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
  const count = assetIds.length + materials.length;
  const dimensions = result.coverFormats[format];
  const revision = result.coverVariants[format];
  const media = `${basePath}/cover-${format}.jpg`;
  const preview = revision ? `${media}?v=${revision}` : null;

  useEffect(() => {
    if (notice) previewPane.current?.scrollIntoView({block: 'nearest'});
  }, [notice]);

  useEffect(() => {
    if (!reference) return;
    const url = URL.createObjectURL(reference);
    setReferenceUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [reference]);

  function addMaterials(event) {
    setNotice('');
    const added = Array.from(event.target.files);
    event.target.value = '';
    if (added.length + count > MAX_COVER_MATERIALS) {
      setError('最多使用 4 份补充素材。');
      return;
    }
    setMaterials([...materials, ...added.map(file => ({id: ++nextMaterialId.current, file}))]);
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
      const cover = await request(`${basePath}/cover`, {
        ...source, format, reference: style, materials: images, assetIds, notes,
      });
      onGenerated(cover);
      setNotice(`抖音${dimensions.label}封面已保存。`);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setGenerating(false);
    }
  }

  return <Modal open={open} title="定制抖音封面" centered width={780} footer={null}
    onCancel={onClose} closable={!generating} mask={{closable: !generating}} keyboard={!generating}>
    <form className="wb-cover-editor" onSubmit={submit}>
      <div className="wb-cover-editor-grid">
        <section ref={previewPane} className="wb-cover-preview" aria-label="输出预览" aria-busy={generating}>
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
                setNotice('');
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
                  setNotice('');
                }}/>)}
            </ul>}
            {assets.length > 0 && <details className="wb-cover-material-library">
              <summary>{result.frames ? '从分镜选择画面' : '从任务素材库选择'}{assetIds.length > 0 && `（已选 ${assetIds.length}）`}</summary>
              <div className="wb-cover-materials-body">
                {result.frames && <small className="wb-muted">每个所选分镜取中间一帧作为素材。</small>}
                {assets.map(asset => {
                  const checked = assetIds.includes(asset.id);
                  return <label className="wb-cover-asset" key={asset.id}>
                    <input type="checkbox" checked={checked} disabled={!checked && count >= MAX_COVER_MATERIALS}
                      onChange={event => {
                        setAssetIds(event.target.checked ? [...assetIds, asset.id] : assetIds.filter(id => id !== asset.id));
                        setError('');
                        setNotice('');
                      }}/>
                    <span>{asset.name}</span>
                  </label>;
                })}
              </div>
            </details>}
          </section>
          <label className="wb-field">
            <span>封面要求（选填）</span>
            <textarea rows={2} maxLength={500} value={notes} onChange={event => {setNotes(event.target.value); setNotice('');}}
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
          参考图、素材和成片内容将发送给 {service.host}，生成可能产生费用。
        </p>}
        <ModelSettingsLink label="封面模型" model={service?.ready ? service.model : ''} onClick={onOpenModelSettings}/>
        <button className="primary" type="submit" disabled={!reference || !service?.ready || generating}>
          {generating ? '生成中…' : revision ? '重新生成' : '生成封面'}
        </button>
      </div>
    </form>
  </Modal>;
}
