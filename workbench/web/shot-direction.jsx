import React, {useEffect, useState} from 'react';
import {InputNumber, Select} from 'antd';
import {selectClassNames} from './ui';
import {request} from './api';
import {EvidenceFrames, EvidenceNotes} from './reference-evidence';
import {assetLabel, drawingLabels, newDirection, segmentLabel} from './reference-evidence.mjs';

const mediumLabels = {auto:'自动判断', illustration:'插画与运镜', mixed:'插画与动态前景', vector:'矢量动画', existing:'已有素材'};
const transitionLabels = {cut: '硬切', 'pan-up': '向上推移', 'pan-left': '向左推移'};
const selectOptions = {className:'workbench-select', classNames:selectClassNames};
const entries = labels => Object.entries(labels).map(([value,label]) => ({value,label}));
const fieldOptions = {mode:'tags', tokenSeparators:['，', ',', '、']};

// Project evidence is immutable for this version. Never fetch a newer library analysis in its place.
function useEvidence(job, enabled) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const snapshot = job.referenceEvidence;
  const id = job.id;
  const key = [id, job.referenceProfile?.id, job.referenceProfile?.analyzedAt, attempt].join(':');
  useEffect(() => {
    if (!enabled || snapshot) return;
    const controller = new AbortController();
    request('/api/jobs/' + id + '/reference-evidence', null, controller.signal).then(data => {
      if (!controller.signal.aborted) setResult({key, data});
    }).catch(error => {
      if (!controller.signal.aborted) setResult({key, error: error.message});
    });
    return () => controller.abort();
  }, [id, enabled, key, snapshot]);
  return {evidence: snapshot || (result?.key === key && result.data),
    error: result?.key === key && result.error, retry:() => setAttempt(n => n + 1)};
}

export function StyleReview({review, onSelect, firstIndex = 0}) {
  if (!review) return null;
  const issues = review.issues || [];
  return <section className="wb-style-review" data-status={review.status} aria-label="风格检查">
    <strong>风格检查 · {review.status === 'blocked' ? '需先修复' : review.status === 'ready' ? '自动检查通过' : '尚待复核'}</strong>
    {review.coverage?.segments > 0 && <small>附原片帧 {review.coverage.withFrames} / {review.coverage.segments} 段
      {review.coverage.modes?.length > 0 && ' · ' + review.coverage.modes.join('、')}
    </small>}
    {issues.length > 0 && <div className="wb-style-issues">
      {issues.map((issue, i) => {
        const index = firstIndex + issue.scene - 1;
        return <div key={i} data-level={issue.level}>
          {Number.isInteger(index) && index >= 0 && (onSelect
            ? <button type="button" className="text-button" onClick={() => onSelect(index)}>第 {index + 1} 镜</button>
            : <span>第 {index + 1} 镜 · </span>)}
          {issue.message}
        </div>;
      })}
    </div>}
  </section>;
}

function CameraControls({direction, change, disabled, first}) {
  const camera = direction.camera || newDirection().camera;
  return <details className="wb-direction-camera">
    <summary>机位、转场与字幕 · {transitionLabels[direction.transition] || '硬切'}</summary>
    <div className="wb-camera-grid">
      <span/><span>横向中心</span><span>纵向中心</span><span>倍率</span>
      {['start','end'].map(which => {
        const name = which === 'start' ? '起点' : '终点';
        const point = camera[which] || camera.start;
        return <React.Fragment key={which}>
          <span>{name}</span>
          {['横向中心','纵向中心','倍率'].map((axis,i) => <InputNumber key={axis} size="small"
            aria-label={name + axis} disabled={disabled} min={i === 2 ? 1 : 0} max={i === 2 ? 5 : 1}
            step={i === 2 ? 0.1 : 0.01} value={point[i]} onChange={value => {
              if (value !== null) change({camera:{...camera, [which]:point.map((v,j) => j === i ? value : v)}});
            }}/>)}
        </React.Fragment>;
      })}
    </div>
    <small>中心坐标按画幅比例填写，左上角为 0，右下角为 1。放大后可移动取景中心。</small>
    <div className="wb-direction-grid">
      <label className="wb-field"><span>入镜方式</span>
        <Select {...selectOptions} aria-label="入镜方式" disabled={disabled || first} value={direction.transition}
          options={entries(transitionLabels)} onChange={transition => change({transition})}/>
      </label>
      <label className="wb-field"><span>字幕纵向位置</span>
        <InputNumber aria-label="字幕纵向位置" min={.4} max={.92} step={.01} disabled={disabled}
          value={direction.captionY} onChange={captionY => {if (captionY !== null) change({captionY});}}/>
      </label>
    </div>
    <div className="wb-evidence-actions">
      {direction.family === 'halftone-comic' && <label><input type="checkbox" checked={!!direction.split} disabled={disabled}
        onChange={e => change({split:e.target.checked})}/> 漫画上下分格</label>}
      <label><input type="checkbox" checked={!!direction.hold} disabled={disabled}
        onChange={e => change({hold:e.target.checked})}/> 有意静止</label>
    </div>
  </details>;
}

export function ShotIllustration({job, scene, sceneIndex, assets, assetBase, disabled, generating, setGenerating,
  openSettings, addAsset, adopt}) {
  const [open, setOpen] = useState(false);
  const [service, setService] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  const [instruction, setInstruction] = useState('');
  const [guideId, setGuideId] = useState('');
  const [result, setResult] = useState(null);
  const guides = assets.filter(asset => asset.generated && asset.kind === 'image');
  const guide = guides.find(asset => asset.id === guideId);
  const adopted = result && scene.direction.assetIds?.includes(result.id);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setService(null);
    request('/api/cover-provider', null, controller.signal).then(info => {
      if (!controller.signal.aborted) setService(info);
    }).catch(err => {
      if (!controller.signal.aborted) setService({ready:false, error:err.message});
    });
    return () => controller.abort();
  }, [open, attempt]);

  async function generate() {
    if (disabled || !service?.ready || !scene.direction.references?.length) return;
    setGenerating(true);
    setError('');
    try {
      const asset = await request('/api/jobs/' + job.id + '/illustration', {
        version:job.version, sceneIndex, scene, instruction:instruction.trim(), guideId:guide?.id,
        host:service.host, model:service.model,
      });
      if (!asset.generated || asset.kind !== 'image' || !asset.id || !asset.file) {
        throw new Error('未收到可用的示意插画，请先检查素材库。');
      }
      addAsset(asset);
      setResult(asset);
    } catch (err) {
      setError(err.message);
    } finally {
      setGenerating(false);
    }
  }

  return <details className="wb-illustration" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>生成本镜插画</summary>
    <p>插画用于示意和动画分层，不能作为真实证据。生成后先存入本项目素材库，采用后才会进入本镜。</p>
    {open && <>
      {!!guides.length && <label className="wb-field"><span>造型参考（可选）</span>
        <Select {...selectOptions} aria-label="造型参考" disabled={disabled} allowClear
          value={guide?.id} placeholder="选择本项目已生成的插画" onChange={setGuideId}
          options={guides.map(item => ({value:item.id, label:assetLabel(item, assets, false)}))}/>
      </label>}
      {guide && <img className="wb-illustration-guide" src={assetBase + guide.file} alt={'造型参考 · ' + guide.name}/>}
      <label className="wb-field"><span>插画要求（可选）</span>
        <textarea rows={2} maxLength={500} value={instruction} disabled={disabled}
          placeholder="例如，沿用上一镜人物的衣着，给抬起的手留出空间" onChange={e => setInstruction(e.target.value)}/>
      </label>
      {!service ? <small role="status">正在读取图像服务设置…</small> : service.ready
        ? <p>点击确认后，本镜编排、引用的原片帧或画风样张、插画要求和选中的造型参考将发送给
            <strong> {service.host} · {service.model}</strong>，可能产生费用。</p>
        : <p role="alert" className="inline-error">{service.error || '请先配置图像服务，再刷新设置。'}</p>}
      {!scene.direction.references?.length && <small>请先选择本镜引用的原片片段。</small>}
      <div className="wb-evidence-actions">
        <button type="button" className="primary wb-btn-sm" disabled={disabled || !service?.ready || !scene.direction.references?.length}
          onClick={generate}>{generating ? '正在生成插画…' : '确认生成插画'}</button>
        {openSettings && <button type="button" className="text-button" disabled={disabled} onClick={openSettings}>图像服务设置</button>}
        <button type="button" className="text-button" disabled={disabled || !service} onClick={() => setAttempt(n => n+1)}>刷新设置</button>
      </div>
      {error && <p role="alert" className="inline-error">{error}</p>}
      {result && <div className="wb-illustration-result">
        <img src={assetBase + result.file} alt={'本镜示意插画 · ' + result.name}/>
        <div className="wb-evidence-actions">
          <small>{assetLabel(result, assets)}</small>
          <button type="button" className="secondary wb-btn-sm" disabled={disabled || adopted}
            onClick={() => adopt(result.id)}>{adopted ? '本镜已采用' : '本镜采用这张插画'}</button>
        </div>
      </div>}
    </>}
  </details>;
}

export function ShotDirection({job, scene, assets = [], onChange, disabled, first, children}) {
  const direction = scene?.direction;
  const {evidence, error, retry} = useEvidence(job, !!direction);
  if (!direction) return null;
  const {references = [], needs = [], modes = [], assetIds = []} = direction;
  const segments = evidence?.segments || [];
  const change = patch => onChange({...direction, ...patch});
  const selected = references.map(id => segments.find(item => item.id === id)).filter(Boolean);
  const missing = references.filter(id => !selected.some(s => s.id === id));
  const bound = scene.shotType === 'evidence' ? [scene.assetId].filter(Boolean) : assetIds;
  const names = bound.map(id => {
    const asset = assets.find(item => item.id === id);
    return asset ? assetLabel(asset, assets) : id;
  });
  return <section className="wb-direction" aria-label="本镜表现与依据">
    <div className="wb-ref-section-head">
      <strong>本镜表现与依据</strong>
      {evidence?.revision && <small title={evidence.revision}>项目快照 · {String(evidence.revision).slice(0, 10)}</small>}
    </div>
    {needs.length > 0 && <div className="wb-direction-gap" role="status">
      <strong>待补素材 · {needs.join('、')}</strong>
      {onChange && <p>请在素材库上传并绑定本镜所需素材，再移除已解决的缺口。</p>}
    </div>}
    {error ? <div className="inline-error" role="alert">{error}
      <button className="text-button" type="button" onClick={retry}>重试读取快照</button>
    </div> : !evidence ? <small>正在读取参考片快照…</small>
      : missing.length > 0 && <small className="inline-error">快照中找不到片段 {missing.join('、')}</small>}
    {onChange ? <>
      <label className="wb-field"><span>{evidence?.authored ? '画法示例（至少一项）' : '引用原片片段（至少一段）'}</span>
        <Select {...selectOptions} aria-label="引用原片片段" mode="multiple" value={references}
          disabled={disabled || !segments.length} showSearch={{optionFilterProp:'label'}}
          options={segments.map((s, i) => ({value:s.id, label:(i + 1) + ' · ' + segmentLabel(s)}))}
          onChange={references => change({references})}/>
      </label>
      <div className="wb-direction-grid">
        <label className="wb-field"><span>本镜画法</span>
          <Select {...selectOptions} aria-label="本镜画法" value={direction.family} disabled={disabled}
            options={entries(drawingLabels)} onChange={family => change({family, split:family === 'halftone-comic' && direction.split})}/>
        </label>
        <label className="wb-field"><span>表现方式（可输入）</span>
          <Select {...selectOptions} {...fieldOptions} aria-label="本镜表现方式" value={modes} disabled={disabled}
            options={[...new Set(segments.flatMap(s => s.modes || []))].map(value => ({value,label:value}))}
            onChange={modes => change({modes})}/>
        </label>
      </div>
      <label className="wb-field"><span>本镜叙事意图</span>
        <input value={direction.intent || ''} disabled={disabled} onChange={e => change({intent:e.target.value})}/>
      </label>
      <label className="wb-field"><span>动作编排</span>
        <textarea rows={2} value={direction.action || ''} disabled={disabled} onChange={e => change({action:e.target.value})}/>
      </label>
      <div className="wb-direction-grid">
        {scene.shotType !== 'evidence' && <label className="wb-field"><span>嵌入素材</span>
          <Select {...selectOptions} mode="multiple" aria-label="嵌入素材" value={assetIds}
            disabled={disabled} placeholder={assets.length ? '选择素材' : '先在素材库上传'}
            options={assets.map(asset => ({value:asset.id, label:assetLabel(asset, assets)}))}
            onChange={assetIds => change({assetIds})}/>
        </label>}
        <label className="wb-field"><span>还缺哪些素材</span>
          <Select {...selectOptions} {...fieldOptions} aria-label="还缺哪些素材" value={needs}
            placeholder="输入后按回车" disabled={disabled} onChange={needs => change({needs})}/>
        </label>
      </div>
      {scene.shotType === 'mechanism' && <>
        <label className="wb-field"><span>制作方式</span>
          <Select {...selectOptions} aria-label="制作方式" value={direction.medium || 'auto'} disabled={disabled}
            options={entries(mediumLabels).filter(o => o.value !== 'auto' || !direction.medium || direction.medium === 'auto')}
            onChange={medium => change({medium})}/>
        </label>
        {['illustration','mixed'].includes(direction.medium) && <>
          <div className="wb-direction-grid">
            <label className="wb-field"><span>角色组</span>
              <input value={direction.castKey || ''} disabled={disabled} placeholder="默认沿用主角"
                onChange={e => change({castKey:e.target.value})}/></label>
            <label className="wb-field"><span>画稿名</span>
              <input value={direction.artKey || ''} disabled={disabled} placeholder="同组同名复用，留空新绘"
                onChange={e => change({artKey:e.target.value})}/></label>
          </div>
          <label className="wb-field"><span>插画构图</span>
            <textarea rows={2} value={direction.artBrief || ''} disabled={disabled}
              placeholder="主体、表情、动作、留给动态前景的位置" onChange={e => change({artBrief:e.target.value})}/></label>
          {assets.filter(a => a.generated && assetIds.includes(a.id)).map(a =>
            <div className="wb-illustration" key={a.id}><img loading="lazy" alt={'已绑定 · ' + a.name}
              src={'/api/jobs/' + job.id + '/evidence/' + a.file}/><small>已绑定，重新出图前请从嵌入素材中移除。</small></div>)}
        </>}
      </>}
      {children}
      <CameraControls direction={direction} change={change} disabled={disabled} first={first}/>
    </> : <>
      <strong>{[mediumLabels[direction.medium], drawingLabels[direction.family], ...modes].filter(Boolean).join(' · ')}</strong>
      {direction.intent && <p>{direction.intent}</p>}
      {direction.action && <p>{direction.action}</p>}
      <small>{[transitionLabels[direction.transition], direction.hold && '有意静止',
        direction.split && '漫画上下分格', names.length && '素材 · ' + names.join('、')].filter(Boolean).join(' · ')}</small>
    </>}
    <details>
      <summary>镜头衔接与声音设计</summary>
      {[['continuity','主体造型与场景约定'],['entry','入镜状态'],['exit','出镜状态'],['sound','声音落点'],['alternative','备选方案与取舍']].map(([key, name]) =>
        onChange ? <label key={key} className="wb-field"><span>{name}</span>
          <textarea rows={2} disabled={disabled} value={direction[key] || ''} onChange={e => change({[key]:e.target.value})}/>
        </label> : <p key={key}><small>{name} · </small>{direction[key] || '未记录'}</p>)}
    </details>
    {selected.map(s => <details key={s.id}>
      <summary>{evidence?.authored ? "画法" : "原片"} {segmentLabel(s)}</summary>
      {evidence?.authored ? <p>{s.action}</p> : <EvidenceFrames segment={s}/>}
      {!evidence?.authored && <EvidenceNotes segment={s}/>}
    </details>)}
  </section>;
}
