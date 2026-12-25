import React from 'react';
import {InputNumber, Select} from 'antd';
import {selectClassNames} from './ui';
import {assetLabel, newDirection} from './reference-evidence.mjs';

const transitionLabels = {cut: '硬切', 'pan-up': '向上推移', 'pan-left': '向左推移'};
const selectOptions = {className:'workbench-select', classNames:selectClassNames};
const entries = labels => Object.entries(labels).map(([value,label]) => ({value,label}));
const fieldOptions = {mode:'tags', tokenSeparators:['，', ',', '、']};

export function StyleReview({review, onSelect, firstIndex = 0}) {
  if (!review) return null;
  const issues = (review.issues || []).filter(issue => !['text-only','measured','mode'].includes(issue.code));
  if (!issues.length) return null;
  return <section className="wb-style-review" data-status={review.status} aria-label="画面检查">
    <strong>画面检查 · {review.status === 'blocked' ? '需先修复' : '请复核'}</strong>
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

export function ShotDirection({scene, assets = [], onChange, disabled, first}) {
  const direction = scene?.direction;
  if (!direction) return null;
  const {needs = [], assetIds = []} = direction;
  const change = patch => onChange({...direction, ...patch});
  const bound = scene.shotType === 'evidence' ? [scene.assetId].filter(Boolean) : assetIds;
  const names = bound.map(id => {
    const asset = assets.find(item => item.id === id);
    return asset ? assetLabel(asset, assets) : id;
  });
  return <section className="wb-direction" aria-label="镜头动作">
    {needs.length > 0 && <div className="wb-direction-gap" role="status">
      <strong>待补素材 · {needs.join('、')}</strong>
      {onChange && <p>请在素材库上传并绑定本镜所需素材，再移除已解决的缺口。</p>}
    </div>}
    {onChange ? <>
      <label className="wb-field"><span>本镜叙事意图</span>
        <input value={direction.intent || ''} disabled={disabled} onChange={e => change({intent:e.target.value})}/>
      </label>
      <label className="wb-field"><span>动作编排</span>
        <textarea rows={2} value={direction.action || ''} disabled={disabled} onChange={e => change({action:e.target.value})}/>
      </label>
      <details open={needs.length > 0 || assetIds.length > 0}>
        <summary>真实素材{bound.length > 0 && ' · ' + names.join('、')}</summary>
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
      </details>
      <CameraControls direction={direction} change={change} disabled={disabled} first={first}/>
    </> : <>
      {direction.intent && <p>{direction.intent}</p>}
      {direction.action && <p>{direction.action}</p>}
      <small>{[transitionLabels[direction.transition], direction.hold && '有意静止',
        direction.split && '漫画上下分格', names.length && '素材 · ' + names.join('、')].filter(Boolean).join(' · ')}</small>
    </>}
    <details>
      <summary>镜头衔接与声音设计</summary>
      {[['continuity','主体造型与场景约定'],['entry','入镜状态'],['exit','出镜状态'],['sound','声音落点']].map(([key, name]) =>
        onChange ? <label key={key} className="wb-field"><span>{name}</span>
          <textarea rows={2} disabled={disabled} value={direction[key] || ''} onChange={e => change({[key]:e.target.value})}/>
        </label> : <p key={key}><small>{name} · </small>{direction[key] || '未记录'}</p>)}
    </details>
  </section>;
}
