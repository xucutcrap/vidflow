import React, {useEffect, useState} from 'react';
import {InputNumber} from 'antd';
import {request} from './api';

export function artworkPlan(scenes, assets) {
  const generated = new Set(assets.filter(a => a.generated).map(a => a.id));
  const pending = [], adopted = new Set(), keys = new Set();
  scenes.forEach((shot, index) => {
    const d = shot.direction;
    if (!d || shot.shotType !== 'mechanism' || d.needs?.length) return;
    const key = JSON.stringify([d.castKey?.trim() || '', d.artKey?.trim() || index]);
    if (d.assetIds?.some(id => generated.has(id))) adopted.add(key);
    else if (d.medium === 'mixed' || (d.medium === 'illustration' && !d.assetIds?.length)) {
      pending.push(index);
      keys.add(key);
    }
  });
  return {pending, limit:[...keys].filter(k => !adopted.has(k)).length};
}

// Only look up the provider after the user opens this section. Consent is scoped to one submission.
export function ArtworkOption({plan, value, change, submit, disabled, openSettings}) {
  const [open, setOpen] = useState(false);
  const [attempt, refresh] = useState(0);
  const [service, setService] = useState(null);
  const [max, setMax] = useState(value?.limit || 12);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setService(null);
    request('/api/cover-provider', null, controller.signal).then(info => {
      if (!controller.signal.aborted) setService(info);
    }).catch(err => {
      if (!controller.signal.aborted) setService({error:err.message});
    });
    return () => controller.abort();
  }, [open, attempt]);
  const limit = plan ? Math.max(plan.limit, 1) : max;
  const consent = service?.ready && limit ? {host:service.host, baseUrl:service.baseUrl, model:service.model, limit} : null;
  return <details className="wb-illustration wb-artwork" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{plan ? '批量插画 · ' + plan.pending.length + ' 镜，预计新增 ' + plan.limit + ' 张'
      : value ? '已启用连续插画 · 最多 ' + value.limit + ' 张' : '启用连续插画 · 关闭时仅绘制矢量动画'}</summary>
    {open && <>
      {plan ? <p>第 {plan.pending.map(i => i+1).join('、')} 镜。按角色沿用造型，同名画稿共用，完成后返回分镜核对。</p>
        : <label>本次插画上限 <InputNumber aria-label="本次插画上限" min={1} max={540} precision={0}
          value={max} disabled={disabled} onChange={n => {setMax(n); change(null);}}/> 张，超出将暂停出图。</label>}
      {!service ? <small role="status">正在读取图像服务…</small> : service.ready
        ? <p>分镜要求、引用的原片帧或内置样张、角色参考图将发送给 <strong>{service.host} · {service.model}</strong>。按需生成，可能产生费用。</p>
        : <p role="alert">{service.error || '请先配置图像服务。'}</p>}
      <div className="wb-evidence-actions">
        {submit ? <button type="button" className="primary wb-btn-sm" disabled={disabled || !consent}
          onClick={() => submit(consent)}>确认批量生成并绑定</button>
          : <label><input type="checkbox" checked={!!value} disabled={disabled || (!value && !consent)}
            onChange={e => change(e.target.checked ? consent : null)}/> 生成动画时按镜自动出图</label>}
        {openSettings && <button type="button" className="text-button" disabled={disabled} onClick={openSettings}>图像服务设置</button>}
        <button type="button" className="text-button" disabled={disabled || !service}
          onClick={() => {change?.(null); refresh(n => n+1);}}>刷新服务</button>
      </div>
    </>}
  </details>;
}
