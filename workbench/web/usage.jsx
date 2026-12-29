import React, {createContext, useContext, useEffect, useState} from 'react';
import {AutoComplete, Modal, Select} from 'antd';
import {Icon, UsageSkeleton, selectClassNames, useMinSkeleton} from './ui';
import {poll, request} from './api';

const labels = {
  article:'来源', script:'口播', voice:'配音', recording:'真人录制', storyboard:'分镜', preview:'审片', final:'导出',
  cover:'定制封面', download:'下载', analysis:'拆解', rewrite:'口播改写', job:'视频创作', reference:'参考视频',
  legacy:'历史记录', unclassified:'历史间隔', waiting:'失败或取消后等待', choose:'选择音色', style:'选择画风',
  awaiting_upload:'等待上传', ready_to_transcribe:'待转写', transcript_review:'校对实录', approved:'已确认',
  first:'首次执行', manual:'手动重试', auto:'自动重试', redo:'主动重做', resume:'继续制作',
  review:'待审核', paused:'已暂停', running:'进行中', queued:'排队中', failed:'失败', cancelled:'已取消',
  ok:'完成', interrupted:'中断', completed:'已完成', unknown:'待核实', confirmed:'已确认', estimated:'估算',
  previewing:'试听', generating:'合成配音', text_generating:'文本分镜', sample_generating:'关键镜头',
  visual_generating:'全片绘制', scene_redo:'重画镜头', preparing:'预检', transcribing:'本机转写', analyzing:'人物分析',
  text_review:'编辑分镜', sample_review:'审核关键镜', key_setup:'选择关键镜', text_setup:'准备分镜',
  preview_ready:'确认试听', full_ready:'确认配音', complete:'完成', input:'输入', output:'输出',
  cacheRead:'缓存读取', cacheWrite:'缓存写入', seconds:'秒', characters:'字符', images:'张', calls:'次',
};
const dimensionHeaders = {
  owner: '项目与参考片',
  stage: '步骤与模型',
  phase: '环节与模型',
  shot: '镜头与模型',
  batch: '拆解批次',
  model: '模型与覆盖步骤',
  provider: '网关与覆盖步骤',
  reason: '原因与涉及步骤',
};
const kindBadges = {
  call: '模型请求',
  state: '状态',
  local: '本机',
  delay: '等待',
};
const SHOW_COSTS = false;
const unitNames = {tokens:'每百万 Token', characters:'每万字符', seconds:'每秒音频', images:'每张图片', calls:'每次请求'};
const name = key => labels[key] || key;
const dateTime = time => new Date(time).toLocaleString('zh-CN', {hour12:false});
const number = value => value > 0 && value < .0001 ? '<0.0001' : value.toLocaleString('zh-CN', {minimumFractionDigits:2, maximumFractionDigits:4});
const symbol = key => key === 'USD' ? '$' : '¥';

function fmtCount(n) {
  const val = Number(n || 0);
  if (val >= 1_000_000) return (val / 1_000_000).toFixed(2).replace(/\.?0+$/, '') + 'M';
  if (val >= 10_000) return (val / 1_000).toFixed(1).replace(/\.0$/, '') + 'k';
  return val.toLocaleString('zh-CN');
}

function tokenBreakdown(units) {
  const count = key => Number(units[key] || 0).toLocaleString('zh-CN');
  const unsplit = units.totalTokens ? `${count('totalTokens')} Token（未区分输入和输出）` : '';
  if (unsplit && !units.input && !units.output && !units.cacheRead && !units.cacheWrite) return unsplit;
  let text = `输入 ${count('input')} / 输出 ${count('output')} Token`;
  if (Number(units.cacheRead) > 0) text += ` · 缓存读取 ${count('cacheRead')}`;
  if (Number(units.cacheWrite) > 0) text += ` · 缓存写入 ${count('cacheWrite')}`;
  return unsplit ? text + ' · ' + unsplit : text;
}

function formatUnitsSummary(units, calls = 0, legacy = false) {
  const u = units || {};
  const parts = [];
  const inp = Number(u.input || 0);
  const out = Number(u.output || 0);
  const cache = Number(u.cacheRead || 0);
  const cacheWrite = Number(u.cacheWrite || 0);
  if (u.totalTokens || inp > 0 || out > 0 || cache > 0 || cacheWrite > 0 || ['input', 'output', 'cacheRead', 'cacheWrite'].some(key => key in u)) {
    parts.push(tokenBreakdown(u));
  }
  if (Number(u.characters) > 0) parts.push(`${fmtCount(u.characters)} 字符`);
  if (Number(u.seconds) > 0) {
    parts.push(`${Number(u.seconds).toLocaleString('zh-CN', {maximumFractionDigits: 1})} 秒音频`);
  }
  if (Number(u.images) > 0) parts.push(`${fmtCount(u.images)} 张图`);
  if (parts.length) return parts.join(' · ');
  if (legacy && !calls) return '未记录';
  return calls > 0 ? '未返回用量' : '本机处理';
}

function TokenSummary({stats}) {
  const units = stats.units || {};
  const total = ['totalTokens', 'input', 'output', 'cacheRead', 'cacheWrite'].reduce((sum, key) => sum + Number(units[key] || 0), 0);
  const recorded = Number(stats.tokenCalls || 0);
  const missing = Math.max(0, Number(stats.calls || 0) - recorded);
  return <div className="vf-token-summary">
    <span className="vf-kpi-label">Token 用量{missing && recorded ? '（已记录）' : ''}</span>
    <strong className="vf-kpi-value wb-mono">{recorded ? `${total.toLocaleString('zh-CN')} Token` : '未记录'}</strong>
    {recorded > 0 && <small className="wb-mono">{tokenBreakdown(units)}</small>}
    {missing > 0 && <small>{missing} 次请求未记录 Token，可能按其他单位计量</small>}
    {stats.legacy && <small>历史记录可能不完整</small>}
  </div>;
}

function shortTimestamp(ms) {
  if (!ms) return '—';
  const d = new Date(ms);
  const now = new Date();
  const hm = d.toLocaleTimeString('zh-CN', {hour: '2-digit', minute: '2-digit', hour12: false});
  if (d.toDateString() === now.toDateString()) return `今天 ${hm}`;
  if (d.getFullYear() === now.getFullYear()) {
    return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${hm}`;
  }
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
}

export function duration(ms) {
  if (ms == null) return '未记录';
  if (ms < 1000) return ms + ' 毫秒';
  const seconds = Math.floor(ms / 1000);
  return [seconds >= 3600 && Math.floor(seconds / 3600) + '时', seconds >= 60 && Math.floor(seconds / 60) % 60 + '分', seconds % 60 + '秒'].filter(Boolean).join('');
}

export function money(stats, divisor = 1) {
  if (!stats) return '未记录';
  const sums = Object.entries(stats.amounts || {}).map(([c,v]) =>
    (v.estimated != null ? '约 ' : '') + symbol(c) + number((Number(v.confirmed || 0) + Number(v.estimated || 0)) / divisor));
  if (stats.unknown) sums.push(stats.unknown + ' 笔待核实');
  if (stats.legacy) return sums.length ? sums.join(' + ') + '（部分）' : '费用未记录';
  return sums.join(' + ') || '¥0.00';
}

const unitList = values => Object.entries(values || {}).filter(([,v]) => Number(v) !== 0)
  .map(([k,v]) => ['calls','seconds','images','characters'].includes(k) ? v+' '+name(k) : name(k)+' '+v).join(' · ');
const priceList = rate => rate ? Object.entries(rate.prices).map(([k,v]) => name(k) + ' ' + symbol(rate.currency) + v).join(' · ') + ' / ' + unitNames[rate.unit] : '未配置';
export const BillContext = createContext(null);

function useReport(query, revision, paused=false) {
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { setResult(null); }, [query]);
  useEffect(() => {
    if (paused) return;
    setError('');
    return poll(async signal => {
      const value = await request('/api/usage?' + query, null, signal);
      if (!signal.aborted) { setResult(value); setError(''); }
    }, 4000, e => setError(e.message));
  }, [query, revision, paused]);
  return [result, error];
}

const currencies = {CNY:'人民币', USD:'美元'};
const kinds = {call:'模型请求', state:'工作流状态', local:'本机操作', delay:'重试等待'};
const causes = {first:'首次执行', auto:'自动重试', manual:'手动重试', redo:'主动重做', resume:'继续制作'};

function Choice({label, items, value, onChange}) {
  return <Select aria-label={label} classNames={selectClassNames} value={value} onChange={onChange}
    options={Object.entries(items).map(([val, text]) => ({value: val, label: text}))}/>;
}

function FilterChoice({label, placeholder, items, value, onChange}) {
  return <Select
    aria-label={label}
    allowClear
    placeholder={placeholder}
    classNames={selectClassNames}
    value={value || undefined}
    onChange={val => onChange(val || '')}
    options={Object.entries(items).map(([val, text]) => ({value: val, label: text}))}
  />;
}

function RateEditor({seed, close}) {
  const [rates, setRates] = useState([]);
  const [models, setModels] = useState([]);
  const [draft, setDraft] = useState({
    provider: seed?.provider || '*',
    model: seed?.model || '',
    currency: 'CNY',
    unit: seed?.units?.characters ? 'characters' : seed?.units?.seconds ? 'seconds' : seed?.units?.images ? 'images' : 'tokens',
    prices: {},
  });
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const load = () => request('/api/usage/rates').then(r => { setRates(r.rates); setModels(r.models); }).catch(e => setMessage(e.message));
  useEffect(() => { load(); }, []);

  async function save(e) {
    e.preventDefault();
    if (saving) return;
    if (!draft.model.trim()) { setMessage('请选择或输入模型 ID'); return; }
    setSaving(true);
    try {
      await request('/api/usage/rates', draft);
      await load();
      setMessage('价格已生效。');
    } catch (err) { setMessage(err.message); } finally { setSaving(false); }
  }

  const editor = <div className="vf-usage vf-rate-editor">
    <form onSubmit={save} className="vf-rate-grid">
      <label>
        <span>网关域名（* 通用）</span>
        <input required value={draft.provider} onChange={e => setDraft({...draft, provider: e.target.value})} placeholder="例如 dashscope.aliyuncs.com"/>
      </label>
      <label>
        <span>模型名称</span>
        <AutoComplete
          aria-label="模型名称"
          classNames={selectClassNames}
          value={draft.model}
          onChange={model => setDraft({...draft, model})}
          options={models.map(value => ({value}))}
          placeholder="选择或输入模型 ID"
          showSearch={{filterOption: (input, option) => option.value.toLowerCase().includes(input.toLowerCase())}}
        />
      </label>
      <label>
        <span>币种</span>
        <Choice label="币种" items={currencies} value={draft.currency} onChange={currency => setDraft({...draft, currency})}/>
      </label>
      <label>
        <span>计费单位</span>
        <Choice label="计费单位" items={unitNames} value={draft.unit} onChange={unit => setDraft({...draft, unit})}/>
      </label>
      {(draft.unit === 'tokens' ? ['input', 'output', 'cacheRead', 'cacheWrite'] : [draft.unit]).map(k => (
        <label key={k}>
          <span>{draft.unit === 'tokens' ? name(k) : unitNames[k]}单价</span>
          <input
            type="number"
            min="0"
            step="any"
            required={!k.startsWith('cache')}
            value={draft.prices[k] ?? ''}
            onChange={e => setDraft({...draft, prices: {...draft.prices, [k]: e.target.value}})}
          />
        </label>
      ))}
      <div className="vf-rate-submit">
        <button className="primary" aria-disabled={saving}>保存单价</button>
      </div>
    </form>
    {message && <p className="vf-rate-feedback" role="status">{message}</p>}
    {!!rates.length && <div className="vf-rate-history">
      <h3>价格历史</h3>
      {rates.map(r => (
        <div key={r.version} className="vf-rate-line">
          <button type="button" className="text-button" onClick={() => { setDraft(r); setMessage(''); }}>
            {r.model} · {r.provider}
          </button>
          <small>{priceList(r)} · {dateTime(r.effective)} 生效</small>
        </div>
      ))}
    </div>}
  </div>;

  return <Modal open centered zIndex={1350} width={600} footer={null}
    title="计费单价" onCancel={close}>{editor}</Modal>;
}

export function Prices({seed}) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="vf-prices-btn" onClick={() => setOpen(true)}>计费单价</button>
    {open && <RateEditor seed={seed} close={() => setOpen(false)}/>}
  </>;
}

function Reconcile({entry, close, done}) {
  const [amount, setAmount] = useState(entry.amount || '');
  const [currency, setCurrency] = useState(entry.currency || 'CNY');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    try {
      await request('/api/usage/confirm', {id: entry.id, amount, currency});
      done();
      close();
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }

  const editor = <div className="vf-usage vf-reconcile">
    <div className="vf-reconcile-meta">
      <strong>{entry.model}</strong>
      <span>{dateTime(entry.start)}{entry.requestId ? ` · ${entry.requestId}` : ''}</span>
    </div>
    <label className="vf-reconcile-label">服务商实扣金额</label>
    <div className="vf-reconcile-inputs">
      <Choice label="结算币种" items={currencies} value={currency} onChange={setCurrency}/>
      <input
        aria-label="实扣金额"
        type="number"
        min="0"
        step="any"
        value={amount}
        onChange={e => setAmount(e.target.value)}
      />
    </div>
    {error && <p className="wb-inline-alert" role="alert">{error}</p>}
  </div>;

  return <Modal open centered zIndex={1400} title="核对实际扣费"
    onCancel={close} onOk={save} confirmLoading={busy} okText="确认金额" cancelText="取消">{editor}</Modal>;
}

function EventRow({record: r, ownerName, filter, setFilter, refresh, scope}) {
  const [action, setAction] = useState(null);
  const call = r.kind === 'call';
  const state = r.kind === 'state';
  const label = [
    !scope.stage && name(r.stage),
    r.shot && '第 ' + r.shot + ' 镜',
    r.beats && '拍 ' + r.beats,
    name(r.phase),
    state ? name(r.label) : r.label,
  ].filter(Boolean).join(' · ');
  const status = r.end ? name(['failed', 'cancelled', 'completed'].includes(r.outcome) ? r.outcome : r.status) : '进行中';
  const elapsed = r.status === 'interrupted' ? '时长未知' : duration((r.end ?? Date.now()) - r.start);
  const pricingClass = r.amount == null ? 'is-unknown' : r.pricing === 'confirmed' ? 'is-confirmed' : 'is-estimated';
  const amountText = r.amount == null ? '待核实' : symbol(r.currency) + number(Number(r.amount));
  const pricingLabel = r.amount == null ? null : name(r.pricing);
  const timing = r.end && r.status !== 'interrupted' && Math.floor(r.start / 1000) !== Math.floor(r.end / 1000)
    ? dateTime(r.start) + ' – ' + (new Date(r.start).toDateString() === new Date(r.end).toDateString()
      ? new Date(r.end).toLocaleTimeString('zh-CN', {hour12: false}) : dateTime(r.end))
    : dateTime(r.start);
  const nonDefaultReason = !['first', 'legacy'].includes(r.reason) ? name(r.reason) : null;
  const abnormalStatus = status !== '完成' ? status : null;

  const content = <>
    <span className="vf-event-copy">
      <span className="vf-event-head">
        <strong className="vf-event-title">{label}</strong>
        <span className={`vf-kind-tag kind-${r.kind}`}>{kindBadges[r.kind] || r.kind}</span>
        {nonDefaultReason && <span className="vf-reason-tag">{nonDefaultReason}</span>}
        {abnormalStatus && (
          <span className={`vf-status-tag${['失败', '中断'].includes(abnormalStatus) ? ' is-error' : ''}`}>
            {abnormalStatus}
          </span>
        )}
      </span>
      <span className="vf-event-sub">
        {ownerName && <span className="vf-event-owner">{ownerName}</span>}
        {r.model && <code className="vf-event-model">{r.model}</code>}
        <span className="vf-event-time wb-mono">{timing}</span>
      </span>
      {call && <span className="vf-event-sub wb-mono">{formatUnitsSummary(r.units, 1)}</span>}
      {r.error && <small className="vf-event-error">{r.error}</small>}
    </span>
    <span className="vf-event-values wb-mono">
      {SHOW_COSTS && (call ? (
        <b className={`vf-event-amount ${pricingClass}`}>
          {pricingLabel && <em className="vf-pricing-tag">{pricingLabel}</em>}
          <span>{amountText}</span>
        </b>
      ) : (
        <span className="vf-event-no-charge">—</span>
      ))}
      <span className="vf-event-elapsed">{elapsed}</span>
    </span>
  </>;

  if (!call) return <div className="vf-usage-row vf-event-static">{content}</div>;
  return <details className="vf-usage-row is-expandable" onToggle={e => { if (!e.currentTarget.open) setAction(null); }}>
    <summary>{content}</summary>
    <div className="vf-usage-extra">
      <div className="vf-extra-grid">
        <span>网关　{r.provider || '—'}{r.actualModel && r.actualModel !== r.model ? ' · ' + r.actualModel : ''}</span>
        <span>用量　{unitList(r.units) || '未返回'}</span>
        {SHOW_COSTS && <span>价格　{priceList(r.rate)}</span>}
        {r.requestId && <span className="wb-mono">服务商请求号　{r.requestId}</span>}
        {SHOW_COSTS && r.reconciledAt && <span>核对于 {dateTime(r.reconciledAt)}</span>}
      </div>
      <div className="vf-extra-actions">
        {SHOW_COSTS && <button type="button" className="secondary wb-btn-sm" onClick={() => setAction('rate')}>计费单价</button>}
        {r.provider && !scope.provider && !filter.provider && (
          <button type="button" className="secondary wb-btn-sm" onClick={() => setFilter({...filter, provider: r.provider})}>
            筛选此网关
          </button>
        )}
        {SHOW_COSTS && r.end && (
          <button type="button" className="secondary wb-btn-sm" onClick={() => setAction('confirm')}>核对扣费</button>
        )}
      </div>
      {action === 'rate' && <RateEditor seed={r} close={() => setAction(null)}/>}
      {action === 'confirm' && <Reconcile entry={r} close={() => setAction(null)} done={refresh}/>}
    </div>
  </details>;
}

function day(offset = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}

// Only compare monetary values within one currency. Missing prices are never zero.
function knownAmount(stats, currency) {
  const v = stats?.amounts?.[currency];
  return v ? Number(v.confirmed || 0) + Number(v.estimated || 0) : null;
}

function ranked(data, stats) {
  const currencyKeys = Object.keys(stats.amounts || {});
  const currency = currencyKeys.length === 1 ? currencyKeys[0] : null;
  const rows = Object.entries(data || {}).map(([id, value]) =>
    ({id, value, amount: currency ? knownAmount(value, currency) : null}));
  if (SHOW_COSTS && currency) rows.sort((a, b) => (b.amount ?? -1) - (a.amount ?? -1));
  else rows.sort((a, b) => (b.value.lastTime || 0) - (a.value.lastTime || 0) || b.value.processing - a.value.processing);
  return rows;
}

function Total({stats, compact = false}) {
  const amounts = Object.entries(stats.amounts || {});
  const incomplete = stats.legacy || stats.partial || stats.unknown > 0;
  const missing = !amounts.length && incomplete;
  const amount = missing ? (stats.unknown ? '待核实' : '未记录') : money({...stats, legacy: false, unknown: 0});

  return <div className="vf-bill-total">
    <span>{incomplete && amounts.length ? '已知费用' : '累计费用'}</span>
    <strong className={`wb-mono${missing ? ' is-missing' : ''}`}>{amount}</strong>
    {!compact && amounts.map(([c, v]) => v.estimated != null && v.confirmed != null && (
      <small key={c} className="wb-mono">
        已确认 {symbol(c)}{number(+v.confirmed || 0)} · 估算 {symbol(c)}{number(+v.estimated)}
      </small>
    ))}
    {stats.unknown > 0 && <small className="vf-status-warning">{stats.unknown} 笔待核实</small>}
    {(stats.legacy || stats.partial) && <small>{stats.legacy ? '旧版任务缺少费用记录' : '部分记录缺失'}</small>}
  </div>;
}

function processing(stats) {
  return stats.legacy && !stats.processing ? '未记录' : duration(stats.processing);
}

function Receipt({target, close}) {
  const openBill = useContext(BillContext);
  const [result, error] = useReport(new URLSearchParams({owner: target.owner, category: target.category}).toString());
  const showSkeleton = useMinSkeleton(!result && !error);
  const stats = result?.summary;
  const stages = stats ? ranked(stats.stages, stats).filter(row => row.amount > 0) : [];
  const topStageAmount = stages[0]?.amount || 0;

  return <Modal
    open
    centered
    width={420}
    className="vf-bill-modal"
    footer={null}
    onCancel={close}
    title={target.category === 'reference' ? '参考片用量' : '项目用量'}
    zIndex={1200}
  >
    <div className="vf-usage vf-receipt">
      <p className="vf-receipt-title" title={target.title}>{target.title}</p>
      {error ? (
        <p className="wb-inline-alert" role="alert">{error}</p>
      ) : showSkeleton || !result ? (
        <UsageSkeleton compact/>
      ) : !result.count ? (
        <p className="vf-usage-empty">暂无用量记录</p>
      ) : <>
        <div className="vf-receipt-hero">
          <TokenSummary stats={stats}/>
          {SHOW_COSTS && <Total stats={stats} compact/>}
        </div>
        <dl className="vf-receipt-times">
          <div>
            <dt>执行耗时</dt>
            <dd className="wb-mono">{processing(stats)}</dd>
          </div>
          <div>
            <dt>模型请求</dt>
            <dd className="wb-mono">{stats.legacy && !stats.calls ? '未记录' : `${stats.calls} 次`}</dd>
          </div>
        </dl>
        {SHOW_COSTS && !!stages.length && (
          <div className="vf-receipt-stages">
            <h3>{stages.length > 3 ? '主要支出 · 前三项' : '主要支出'}</h3>
            {stages.slice(0, 3).map(({id, value, amount}) => (
              <div key={id} className="vf-receipt-stage-row">
                <span className="vf-receipt-stage-name">{name(id)}</span>
                <span className="vf-receipt-stage-bar" aria-hidden="true">
                  <i style={{width: `${topStageAmount > 0 ? Math.max(8, (amount / topStageAmount) * 100) : 0}%`}}/>
                </span>
                <b className="wb-mono">{money(value)}</b>
              </div>
            ))}
          </div>
        )}
      </>}
      <button type="button" className="primary" onClick={() => { close(); openBill(target); }}>
        查看用量详情
      </button>
    </div>
  </Modal>;
}

export function UsageLink({item, reference = false, children}) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="vf-usage-link" onClick={() => setOpen(true)}>{children || '项目用量'}</button>
    {open && <Receipt target={{
      owner: item.id,
      category: reference ? 'reference' : 'job',
      legacy: item.stageDurations,
      title: item.draft?.title || item.title || item.sourceTitle || item.id.slice(0, 8),
    }} close={() => setOpen(false)}/>}
  </>;
}

function ExtraCosts({stats}) {
  return <>
    {stats.retries > 0 && (
      <span className="vf-rework-pill">
        重试 {stats.retries} 次 · {duration(stats.retryMs)}
        {stats.backoff > 0 && '（等待 ' + duration(stats.backoff) + '）'}
      </span>
    )}
    {stats.redoMs > 0 && (
      <span className="vf-rework-pill">
        主动重做 {duration(stats.redoMs)}
      </span>
    )}
    {SHOW_COSTS && (stats.failed.unknown > 0 || Object.keys(stats.failed.amounts).length > 0) && (
      <span className="vf-rework-pill is-error">失败请求 {money(stats.failed)}</span>
    )}
  </>;
}

function Overview({stats, detail}) {
  const averages = stats.averages;
  const historical = stats.legacy && !stats.calls;
  const hasRework = stats.retries > 0 || stats.redoMs > 0;
  const units = stats.units || {};

  return <section className="vf-overview" aria-label="指标汇总">
    <div className="vf-kpi-cell">
      <TokenSummary stats={stats}/>
    </div>
    {SHOW_COSTS && <div className="vf-kpi-cell"><Total stats={stats}/></div>}

    {detail ? (
      <div className="vf-kpi-cell">
        <span className="vf-kpi-label">执行耗时</span>
        <strong className="vf-kpi-value wb-mono">{processing(stats)}</strong>
        <small className="wb-mono">
          {historical ? '旧版耗时归档' : `${stats.calls} 次模型请求`}
          {stats.exports?.length > 0 ? ` · 导出 ${stats.exports.length} 次` : ''}
        </small>
      </div>
    ) : (
      <div className="vf-kpi-cell">
        <span className="vf-kpi-label">调用与导出</span>
        <div className="vf-kpi-dual wb-mono">
          <strong>{historical ? `${stats.exportCount} 次导出` : `${stats.calls} 次请求`}</strong>
          {!historical && <span className="vf-kpi-calls">导出 {stats.exportCount} 次</span>}
        </div>
        {SHOW_COSTS && averages?.priced > 0 ? (
          <div className="vf-kpi-unit-econ wb-mono">
            <small>
              单条均价 {money(averages.amounts, averages.priced)} · 每分钟 {money(averages.amounts, averages.minutes)}
            </small>
          </div>
        ) : !historical && Object.keys(units).length > 0 ? (
          <small className="wb-mono">{formatUnitsSummary(units, stats.calls, stats.legacy)}</small>
        ) : null}
      </div>
    )}

    <div className="vf-kpi-cell">
      <span className="vf-kpi-label">重试与返工</span>
      <strong className={`vf-kpi-value wb-mono${hasRework ? ' is-warn' : ''}`}>
        {historical ? '—' : `${stats.retries} 次`}
      </strong>
      {hasRework && (
        <div className="vf-rework-list">
          <ExtraCosts stats={stats}/>
        </div>
      )}
    </div>
  </section>;
}

function Entries({query, scope, drill, onClearDrill, refresh, revision, report}) {
  const [filter, setFilters] = useState({});
  const [page, setPage] = useState(0);
  const setFilter = next => { setFilters(next); setPage(0); };
  const params = new URLSearchParams({...query, ...scope, ...filter, offset: page * 50});
  const reuse = page === 0 && !Object.keys(scope).length && !Object.values(filter).some(Boolean);
  const [subset, error] = useReport(params.toString(), revision, reuse);
  const result = reuse ? report : subset;
  const showRowsSkeleton = useMinSkeleton(!result && !error);

  return <>
    <div className="vf-ledger-toolbar">
      <div className="vf-ledger-context">
        <strong className="vf-ledger-count wb-mono">{result ? `共 ${result.count} 条` : '执行明细'}</strong>
        {drill && (
          <span className="vf-drill-chip">
            <span className="vf-drill-dim">{drill.fieldLabel}</span>
            <strong className="vf-drill-val">{drill.title}</strong>
            {drill.value && (
              <span className="vf-drill-metrics wb-mono">
                {processing(drill.value)}
              </span>
            )}
            <button
              type="button"
              className="vf-drill-clear"
              aria-label={`移除${drill.fieldLabel}筛选`}
              onClick={onClearDrill}
            >
              <Icon name="close" size={12}/>
            </button>
          </span>
        )}
        {filter.provider && (
          <span className="vf-drill-chip">
            <span className="vf-drill-dim">网关</span>
            <strong className="vf-drill-val">{filter.provider}</strong>
            <button
              type="button"
              className="vf-drill-clear"
              aria-label="移除网关筛选"
              onClick={() => setFilter({...filter, provider: ''})}
            >
              <Icon name="close" size={12}/>
            </button>
          </span>
        )}
      </div>

      <div className="vf-ledger-filters">
        <FilterChoice
          label="执行类型"
          placeholder="全部记录"
          items={kinds}
          value={filter.kind || ''}
          onChange={kind => setFilter({...filter, kind})}
        />
        {!scope.reason && (
          <FilterChoice
            label="触发原因"
            placeholder="全部原因"
            items={causes}
            value={filter.reason || ''}
            onChange={reason => setFilter({...filter, reason})}
          />
        )}
      </div>
    </div>

    {error && <p className="wb-inline-alert vf-ledger-alert" role="alert">{error}</p>}
    {!error && (showRowsSkeleton || !result) && <UsageSkeleton onlyRows rows={6}/>}
    {!showRowsSkeleton && result && <>
      {result.count > 0 && (
        <div className="vf-ledger-columns" aria-hidden="true">
          <span>执行记录</span>
          <span>耗时</span>
        </div>
      )}
      <div className="vf-entry-list" key={page}>
        {!result.count && <div className="vf-usage-empty">没有符合条件的执行记录</div>}
        {result.records.map(r => (
          <EventRow
            key={r.id}
            record={r}
            ownerName={result.names?.[r.owner]}
            scope={scope}
            filter={filter}
            setFilter={setFilter}
            refresh={refresh}
          />
        ))}
      </div>
      {result.count > 50 && (
        <div className="vf-pagination">
          <button type="button" disabled={!page} className="secondary wb-btn-sm" onClick={() => setPage(page - 1)}>
            上一页
          </button>
          <span className="wb-mono">{page + 1} / {Math.ceil(result.count / 50)}</span>
          <button type="button" disabled={(page + 1) * 50 >= result.count} className="secondary wb-btn-sm" onClick={() => setPage(page + 1)}>
            下一页
          </button>
        </div>
      )}
    </>}
  </>;
}

function Exports({stats}) {
  return <div className="vf-exports-list">
    <div className="vf-exports-head" aria-hidden="true">
      <span>导出记录</span>
      <span>完成时间与执行耗时</span>
      {SHOW_COSTS && <span className="is-right">费用</span>}
    </div>
    {stats.exports.map((e, i) => (
      <div className="vf-export" key={e.end}>
        <div className="vf-export-badge-col">
          <span className={`vf-export-pill${i === 0 ? ' is-first' : ''}`}>
            {i === 0 ? '首次导出' : `第 ${i + 1} 次导出`}
          </span>
          {SHOW_COSTS && e.duration > 0 && !e.legacy && !e.unknown && (
            <small className="wb-mono">{money(e, e.duration / 60)} / 分钟</small>
          )}
        </div>
        <div className="vf-export-time-col wb-mono">
          <span>{dateTime(e.end)}</span>
          <small>执行耗时 {duration(e.processing ?? e.elapsed)}</small>
        </div>
        {SHOW_COSTS && <div className="vf-export-cost-col wb-mono">
          <strong>{money(e)}</strong>
          {i > 0 && <small>新增 {money(e.increment)}</small>}
        </div>}
        {SHOW_COSTS && i === stats.exports.length - 1 && stats.afterExport &&
          (stats.afterExport.unknown > 0 || Object.keys(stats.afterExport.amounts).length > 0) && (
            <p className="vf-export-after">导出后新增 {money(stats.afterExport)}</p>
          )}
      </div>
    ))}
  </div>;
}

function describeObjectStatus(meta, category) {
  if (!meta) return '已归档';
  if (category === 'reference') {
    return meta.status === 'completed' ? '已拆解' : name(meta.status || 'completed');
  }
  if (meta.status === 'completed') return '已完成';
  return [meta.stage && name(meta.stage), meta.status && name(meta.status)].filter(Boolean).join(' · ');
}

function Breakdown({field, rows, stats, objectMeta, describe, choose, projects}) {
  const showMoney = SHOW_COSTS && !(stats.legacy && !stats.calls);
  const showCalls = stats.calls > 0;
  const showUnits = showCalls;
  const showTimeShare = field === 'stage';
  const totalStageProcessing = showTimeShare
    ? rows.reduce((sum, r) => sum + Math.max(0, Number(r.value.processing || 0)), 0)
    : 0;
  const currencyKeys = Object.keys(stats.amounts || {});
  const singleCurrency = currencyKeys.length === 1 ? currencyKeys[0] : null;
  const totalKnown = singleCurrency ? knownAmount(stats, singleCurrency) : null;
  const showCostShare = !projects && showMoney && singleCurrency && totalKnown > 0;

  let colMode = 'standard';
  if (projects) {
    colMode = showMoney && showCalls ? 'proj-full' : showMoney ? 'proj-no-calls' : showCalls ? 'proj-usage' : 'proj-legacy';
  } else if (showTimeShare) {
    colMode = showMoney && showCalls ? 'stage-full' : showMoney ? 'stage-no-calls' : showCalls ? 'stage-usage' : 'stage-legacy';
  } else {
    colMode = showMoney && showCalls ? 'dim-full' : showMoney ? 'dim-no-calls' : showCalls ? 'dim-usage' : 'dim-legacy';
  }

  return <div className={`vf-breakdown mode-${colMode}`}>
    <div className="vf-breakdown-line vf-breakdown-labels" aria-hidden="true">
      <span>{dimensionHeaders[field] || (projects ? '项目与参考片' : '名称')}</span>
      {showUnits && <span className="vf-col-units">资源用量</span>}
      {showTimeShare && <span className="vf-col-time-share">耗时占比</span>}
      {showCalls && <span className="vf-count">调用</span>}
      <span className="vf-col-time">执行耗时</span>
      {projects && <span className="vf-col-active">最近活跃</span>}
      {showMoney && <span className="vf-amount-label">费用</span>}
    </div>
    {rows.map(({id, value, amount}) => {
      const title = describe(id, value);
      const meta = projects ? objectMeta?.[id] : null;
      const statusText = projects ? describeObjectStatus(meta, value.category) : '';
      const models = !projects && !['model'].includes(field) ? (value.modelList || []) : [];
      const coveredStages = !projects && ['model', 'provider', 'reason'].includes(field)
        ? (value.stageList || []).map(name).join(' · ')
        : '';
      const sharePct = showCostShare && amount > 0
        ? `${Math.min(100, (amount / totalKnown) * 100).toFixed(1)}%`
        : null;
      const rowProcessing = Math.max(0, Number(value.processing || 0));
      const timeShareRatio = showTimeShare && totalStageProcessing > 0
        ? Math.min(100, (rowProcessing / totalStageProcessing) * 100)
        : 0;
      const timeShareText = showTimeShare
        ? (value.legacy && !rowProcessing ? '—' : `${timeShareRatio.toFixed(1)}%`)
        : null;
      const avgLatency = !projects && ['model', 'provider'].includes(field) && value.calls > 1 && value.processing > 0
        ? `均 ${duration(Math.round(value.processing / value.calls))}`
        : null;

      return <button
        type="button"
        key={id}
        className="vf-breakdown-line"
        aria-label={title}
        onClick={() => choose(id, value, title)}
      >
        <span className="vf-breakdown-title">
          <span className="vf-breakdown-name-row">
            <b title={title}>{title}</b>
            {projects && (
              <em className={`vf-cat-tag${value.category === 'reference' ? ' is-ref' : ''}`}>
                {name(value.category)}
              </em>
            )}
            {projects && statusText && (
              <em className={`vf-state-chip${meta?.status === 'completed' ? ' is-done' : ''}`}>
                {statusText}
              </em>
            )}
            {models.slice(0, 2).map(m => (
              <code key={m} className="vf-inline-model">{m}</code>
            ))}
            {models.length > 2 && <em className="vf-state-chip">+{models.length - 2}</em>}
            {coveredStages && <span className="vf-covered-stages">{coveredStages}</span>}
            {value.retries > 0 && <em className="vf-retry-tag">重试 {value.retries}</em>}
            {value.failedCalls > 0 && <em className="vf-fail-tag">失败 {value.failedCalls}</em>}
          </span>
        </span>

        {showUnits && (
          <span className="vf-col-units wb-mono" title={formatUnitsSummary(value.units, value.calls, value.legacy)}>
            {formatUnitsSummary(value.units, value.calls, value.legacy)}
          </span>
        )}

        {showTimeShare && (
          <span className="vf-col-time-share wb-mono">
            <span className="vf-time-share-track" aria-hidden="true">
              <i style={{width: `${timeShareRatio > 0 ? Math.max(4, timeShareRatio) : 0}%`}}/>
            </span>
            <span className="vf-time-share-pct">{timeShareText}</span>
          </span>
        )}

        {showCalls && (
          <span className="vf-count wb-mono">
            {value.legacy && !value.calls ? '—' : `${value.calls} 次`}
          </span>
        )}

        <span className="vf-col-time wb-mono">
          <span>{processing(value)}</span>
          {avgLatency && <small>{avgLatency}</small>}
        </span>

        {projects && (
          <span className="vf-col-active wb-mono">{shortTimestamp(value.lastTime)}</span>
        )}

        {showMoney && (
          <span className={'vf-row-amount wb-mono' + (amount == null && (value.unknown || value.legacy) ? ' is-muted' : '')}>
            <span>{money(value)}</span>
            {sharePct && <small className="vf-amount-share">{sharePct}</small>}
          </span>
        )}
      </button>;
    })}
  </div>;
}

function Explorer({result, query, revision, refresh}) {
  const openBill = useContext(BillContext);
  const stats = result.summary;
  const detail = !!query.owner;
  const [selected, setSelected] = useState(null);
  const [drill, setDrill] = useState(null);

  const groups = (detail ? [
    ['stage', '制作步骤', stats.stages],
    ['phase', '制作环节', stats.phases],
    ['shot', '镜头', stats.shots, id => '第 ' + id + ' 镜'],
    ['batch', '拆解记录', stats.batches, (id, v) => v.start ? dateTime(v.start) : '拆解记录'],
    ['exports', '导出记录', stats.exports],
  ] : [
    ['owner', '项目用量', stats.objects, id => result.names[id] || id.slice(0, 8)],
    ['stage', '工作流步骤', stats.stages],
    ['model', '模型用量', stats.models, id => id],
    ['provider', '服务商与网关', stats.providers, id => id],
    ['reason', '触发原因', stats.legacy && !stats.calls ? {} : stats.reasons],
  ]).filter(([, , data]) => Object.keys(data).length);
  groups.push(['entries', '执行明细']);

  const [field, label, data, describe = name] = groups.find(([id]) => id === selected) || groups[0];
  const drillGroup = drill ? groups.find(([id]) => id === drill.field) : null;
  const liveDrillValue = drillGroup?.[2]?.[drill.id] || drill?.value || null;
  const activeDrill = drill && field === 'entries' ? {...drill, value: liveDrillValue} : null;

  const choose = (id, row, title) => {
    if (field === 'owner') {
      openBill({owner: id, category: row.category, title});
    } else {
      setDrill({field, fieldLabel: label, id, title, value: row});
      setSelected('entries');
    }
  };

  return <section className="vf-explorer">
    <div className="vf-explorer-head">
      <div className="vf-view-switch" role="group" aria-label="用量视图">
        {groups.map(([id, title]) => (
          <button
            key={id}
            type="button"
            aria-pressed={id === field}
            onClick={() => { setSelected(id); setDrill(null); }}
          >
            {title}
          </button>
        ))}
      </div>
    </div>

    {field === 'entries' ? (
      <Entries
        key={activeDrill ? `${activeDrill.field}:${activeDrill.id}` : 'all'}
        query={query}
        scope={activeDrill ? {[activeDrill.field]: activeDrill.id} : {}}
        drill={activeDrill}
        onClearDrill={() => setDrill(null)}
        report={result}
        revision={revision}
        refresh={refresh}
      />
    ) : field === 'exports' ? (
      <Exports stats={stats}/>
    ) : (
      <Breakdown
        field={field}
        rows={ranked(data, stats)}
        stats={stats}
        objectMeta={result.objectMeta}
        projects={field === 'owner'}
        describe={describe}
        choose={choose}
      />
    )}
  </section>;
}

function Report({query, paused, target, fullPage = false, onReady}) {
  const [revision, setRevision] = useState(0);
  const [result, error] = useReport(new URLSearchParams(query).toString(), revision, paused);
  const showSkeleton = useMinSkeleton(!result && !error);
  const openBill = useContext(BillContext);
  const ready = Boolean((result && !showSkeleton) || error);

  useEffect(() => {
    if (ready) onReady?.();
  }, [ready, onReady]);

  if (!result || (showSkeleton && !error)) {
    return error
      ? <p className="wb-inline-alert" role="alert">{error}</p>
      : <UsageSkeleton rows={8} fullPage={fullPage}/>;
  }

  if (!result.count) {
    return <div className="vf-empty-card vf-usage-empty">
      <span>{target ? '暂无用量记录' : '所选时间内暂无记录'}</span>
      {target?.legacy && (
        <div className="vf-legacy-durations">
          {Object.entries(target.legacy).map(([k, v]) => (
            <span key={k} className="vf-mini-chip wb-mono">{name(k)} · {duration(v * 1000)}</span>
          ))}
        </div>
      )}
    </div>;
  }

  return <>
    {error && <p className="wb-inline-alert" role="alert">{error}</p>}
    <Overview stats={result.summary} detail={!!target}/>
    <Explorer result={result} query={query} revision={revision} refresh={() => setRevision(n => n + 1)}/>
    {!!result.linked?.length && (
      <section className="vf-linked-card" aria-label="关联任务">
        <span className="vf-linked-label">关联任务</span>
        <div className="vf-linked-list">
          {result.linked.map(owner => {
            const title = result.names[owner] || owner.slice(0, 8);
            return (
              <button
                key={owner}
                type="button"
                className="vf-linked-item"
                onClick={() => openBill({owner, category: 'job', title})}
              >
                {title}
              </button>
            );
          })}
        </div>
      </section>
    )}
  </>;
}

export function BillPage({target, onOpenProject}) {
  return <main className="wb-page vf-usage-page vf-bill-page">
    <div className="vf-usage">
      <header className="vf-bill-banner">
        <div className="vf-bill-banner-title">
          <h1>{target.title}</h1>
          <span className={`vf-cat-tag${target.category === 'reference' ? ' is-ref' : ''}`}>
            {target.category === 'reference' ? '参考片用量' : '项目用量'}
          </span>
        </div>
        {onOpenProject && (
          <button type="button" className="secondary wb-btn-sm" onClick={onOpenProject}>
            打开项目
          </button>
        )}
      </header>
      <Report query={{owner: target.owner, category: target.category}} target={target}/>
    </div>
  </main>;
}

const presets = ['今天', '近七天', '本月', '全部时间', '自定义'];

export function UsagePage({paused}) {
  const [period, setPeriod] = useState('全部时间');
  const [dates, setDates] = useState(['', '']);
  const [entered, setEntered] = useState(false);
  const [from, to] = dates;
  const query = {};
  if (from) query.from = new Date(from + 'T00:00:00').getTime();
  if (to) query.to = new Date(to + 'T23:59:59.999').getTime() + 1;

  function select(label) {
    setPeriod(label);
    if (label === '自定义') return;
    setDates(
      label === '全部时间'
        ? ['', '']
        : [label === '本月' ? day().slice(0, 8) + '01' : day(label === '近七天' ? -6 : 0), day()]
    );
  }

  const toolbar = <div className="vf-toolbar-bar">
    <div className="vf-period" role="group" aria-label="统计时间">
      {presets.map(label => (
        <button type="button" key={label} aria-pressed={label === period} onClick={() => select(label)}>
          {label}
        </button>
      ))}
    </div>
    {period === '自定义' && (
      <div className="vf-date-range">
        <input
          type="date"
          aria-label="统计开始日期"
          value={from}
          onChange={e => setDates([e.target.value, to])}
        />
        <span className="vf-date-sep">至</span>
        <input
          type="date"
          aria-label="统计结束日期"
          value={to}
          onChange={e => setDates([from, e.target.value])}
        />
      </div>
    )}
  </div>;

  return <div className="wb-page vf-usage-page">
    <div className="vf-usage">
      {entered && toolbar}
      {from && to && from > to ? (
        <>{!entered && toolbar}<p className="wb-inline-alert" role="alert">结束日期不能早于开始日期</p></>
      ) : (
        <Report key={dates.join('/')} query={query} paused={paused} fullPage={!entered} onReady={() => setEntered(true)}/>
      )}
    </div>
  </div>;
}
