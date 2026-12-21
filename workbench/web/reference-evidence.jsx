import React, {useEffect, useRef, useState} from 'react';
import {Select} from 'antd';
import {selectClassNames} from './ui';
import {evidenceEdit, evidenceTime, segmentAt, segmentLabel} from './reference-evidence.mjs';

const confidenceLabels = {
  measured: '本机测量', observed: '模型观察', unknown: '尚待核实', manual: '人工校正',
};
const shotFields = [
  ['action', '人物动作', '人物先看向书架，伸手拉开抽屉，随后收回空手。'],
  ['camera', '摄影机', '从固定中景推近到手部特写，人物仍在画面左侧。'],
  ['transition', '转场', '抽屉完全拉开时硬切到俯拍。'],
];

export function EvidenceFrames({segment, onSeek}) {
  const frames = (segment.frames || []).filter(frame => frame.url);
  if (!frames.length) return <small className="wb-muted-copy">本段没有可查看的证据帧。</small>;
  return <div className="wb-evidence-frames">
    {frames.map(frame => {
      const content = <>
        <img loading="lazy" src={frame.url} alt={'证据帧 ' + evidenceTime(frame.time)}/>
        <span className="wb-mono">{evidenceTime(frame.time)}</span>
      </>;
      return onSeek
        ? <button key={frame.filename} type="button" onClick={() => onSeek(frame.time)}>{content}</button>
        : <div key={frame.filename}>{content}</div>;
    })}
  </div>;
}

export function EvidenceNotes({segment}) {
  const regions = segment.textRegions || [];
  const speech = (segment.speech || []).filter(([start, end, word]) =>
    Number.isFinite(start) && Number.isFinite(end) && word);
  const fields = [
    ['observations', '观察原文'], ...shotFields, ['note', '人工批注'],
  ].filter(([key]) => segment[key] || segment.manualFields?.includes(key));
  return <>
    <small className="wb-muted-copy">{confidenceLabels[segment.confidence] || '尚待核实'}</small>
    {fields.length ? <dl className="wb-evidence-notes">
      {fields.map(([key, name]) => <div key={key}><dt>{name}</dt>
        <dd>{segment.manualFields?.includes(key) && <small>已校正 · </small>}{segment[key] || '已清空'}</dd>
      </div>)}
    </dl> : <p className="wb-muted-copy">没有动作和镜头描述，请播放原片核对。</p>}
    {speech.length > 0 && <details className="wb-evidence-speech">
      <summary>口播词戳 · {speech.length} 词</summary>
      <small className="wb-muted-copy">机器识别，需对照原片核对。时间从原片开头起算。</small>
      <ol>{speech.map(([start, end, word], index) => <li key={index}>
        <span className="wb-mono">{start.toFixed(3)}–{end.toFixed(3)} 秒</span>
        <span>{word}</span>
      </li>)}</ol>
    </details>}
    {regions.length > 0 && <details className="wb-evidence-speech wb-evidence-ocr">
      <summary>画面文字位置 · {regions.length} 处</summary>
      {Number.isFinite(segment.captionHintY) && <p>推测字幕中心距画面顶部 {(segment.captionHintY * 100).toFixed(1)}%</p>}
      <small className="wb-muted-copy">机器估计，按画幅给出左、上、宽、高。换字也可能来自识别误差。</small>
      <ol>{regions.map((r, i) => <li key={i}>
        <span>{r.text} · {{single:'单次出现',stable:'位置和文字稳定',changed:'同处换字'}[r.change]}</span>
        <span className="wb-mono">{r.rect.map(v => Math.round(v*100) + '%').join(' · ')}</span>
      </li>)}</ol>
    </details>}
  </>;
}

export function ReferenceEvidence({evidence, videoRef, onMeasure, onSave, busy, draft, onDraft}) {
  const segments = evidence?.segments || [];
  const [selected, setSelected] = useState(0);
  const [playError, setPlayError] = useState('');
  const stopAt = useRef(null);
  const index = draft ? Math.max(0, segments.findIndex(segment => segment.id === draft.id)) : selected;
  const segment = segments[index] || segments[0];

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !segments.length) return;
    function follow() {
      if (stopAt.current != null && video.currentTime >= stopAt.current) {
        video.pause();
        stopAt.current = null;
        return;
      }
      if (draft || video.paused) return;
      const current = segmentAt(segments, video.currentTime);
      if (current >= 0) setSelected(current);
    }
    video.addEventListener('timeupdate', follow);
    return () => video.removeEventListener('timeupdate', follow);
  }, [videoRef, segments, draft]);

  function seek(time, end) {
    const video = videoRef.current;
    if (!video) return;
    video.pause();
    stopAt.current = end ?? null;
    setPlayError('');
    try {
      video.currentTime = time;
      if (end != null) video.play().catch(error => {
        if (error.name !== 'AbortError') setPlayError('无法播放此段，请检查原片是否仍可用。');
      });
    } catch {
      setPlayError('尚未加载原片，请稍后重试。');
    }
  }

  if (!segment) return <div className="wb-ref-tab-body">
    <p>这份拆解尚无逐段证据。可用原片在本机补充候选切点、帧间变化和证据帧。动作含义需要另外核对。</p>
    <div><button type="button" className="secondary" disabled={busy} onClick={onMeasure}>
      {busy ? '正在准备…' : '本机补充证据'}
    </button></div>
    <small className="wb-muted-copy">不调用外部服务。已安装本地语音模型时也会提取词戳。已有项目继续使用创建时的参考版本。</small>
  </div>;

  function select(next) {
    setSelected(next);
    seek(segments[next].start);
  }
  function links(ids) {
    return <div className="wb-evidence-actions">
      {(ids || []).map(id => {
        const i = segments.findIndex(s => s.id === id);
        return i < 0 ? <small key={id}>缺失片段 {id}</small> : <button key={id} type="button"
          className="text-button wb-mono" disabled={!!draft} onClick={() => select(i)}
          title={segmentLabel(segments[i])}>第 {i + 1} 段 · {evidenceTime(segments[i].start)}</button>;
      })}
    </div>;
  }
  const motion = segment.motion;
  const patch = draft && evidenceEdit(draft.revision, draft, segment);
  const error = draft && draft.revision !== evidence.revision ? '证据版本已更新，请核对最新片段后重新校正。'
    : draft?.modes?.some(mode => mode.length > 64) ? '每种表现方式最多 64 字。' : '';
  return <div className="wb-ref-tab-body wb-evidence">
    <div className="wb-ref-section-head">
      <strong>第 {index + 1} / {segments.length} 段 · {
        {opening:'开场',candidate:'候选切点',coverage:'连续段采样'}[segment.boundary] || '片段'
      }</strong>
      <small className="wb-muted" title={evidence.revision}>证据版本 {String(evidence.revision).slice(0, 10)}</small>
    </div>
    {evidence.measurement && <small className="wb-muted-copy">{evidence.measurement}</small>}
    {evidence.ocr && <small className="wb-muted-copy">{evidence.ocr.status === 'unavailable'
      ? '本机文字定位不可用，请对照原帧核对字幕。'
      : `已定位文字的抽检范围为 ${evidence.ocr.frames} / ${evidence.ocr.requested} 帧。`}</small>}
    <div className="wb-evidence-track" role="group" aria-label="逐段证据时间轴">
      {segments.map((item, i) => <button type="button" key={item.id} style={{flexGrow: item.end - item.start}}
        aria-label={'第 ' + (i + 1) + ' 段 ' + segmentLabel(item)} aria-pressed={i === index}
        title={segmentLabel(item)} disabled={!!draft} onClick={() => select(i)}/>)}
    </div>
    <Select className="workbench-select" classNames={selectClassNames} aria-label="选择证据片段"
      value={index} onChange={select} showSearch={{optionFilterProp:'label'}} disabled={!!draft}
      options={segments.map((item, i) => ({value: i, label: (i + 1) + ' · ' + segmentLabel(item)}))}/>
    <div className="wb-evidence-actions">
      <button type="button" className="secondary wb-btn-sm" disabled={!!draft || index <= 0}
        onClick={() => select(index - 1)}>上一段</button>
      <button type="button" className="primary wb-btn-sm" onClick={() => seek(segment.start, segment.end)}>播放本段</button>
      <button type="button" className="secondary wb-btn-sm" disabled={!!draft || index + 1 >= segments.length}
        onClick={() => select(index + 1)}>下一段</button>
      {!draft && <button type="button" className="text-button" disabled={busy}
        onClick={() => {videoRef.current?.pause(); onDraft({...segment, revision: evidence.revision});}}>校正本段</button>}
    </div>
    {playError && <p className="inline-error" role="alert">{playError}</p>}
    <EvidenceFrames segment={segment} onSeek={seek}/>
    {Number.isFinite(motion?.peakTime) && <div className="wb-evidence-actions">
      <span>帧间变化均值 {motion.meanChange ?? '未测得'} · 峰值 {motion.peakChange ?? '未测得'}</span>
      <button type="button" className="text-button" onClick={() => seek(motion.peakTime)}>
        查看峰值帧 {evidenceTime(motion.peakTime)}
      </button>
    </div>}
    <EvidenceNotes segment={segment}/>
    {draft && <div className="wb-ref-edit-form">
      <label className="wb-field"><span>叙事作用</span>
        <input maxLength={180} value={draft.function || ''} disabled={busy}
          onChange={e => onDraft({...draft, function:e.target.value})}/>
      </label>
      <label className="wb-field"><span>表现方式（输入后按回车，可多选）</span>
        <Select mode="tags" className="workbench-select" classNames={selectClassNames} aria-label="本段表现方式"
          tokenSeparators={['，', ',', '、']} maxCount={12} disabled={busy} value={draft.modes}
          options={[...new Set(segments.flatMap(s => s.modes || []))].map(value => ({value, label:value}))}
          onChange={modes => onDraft({...draft, modes})}/>
      </label>
      <small className="wb-muted-copy">只保存改动的字段。每项最多 240 字，可清空，观察原文会保留。</small>
      {shotFields.map(([key, label, example]) => <label key={key} className="wb-field">
        <span>{label}</span>
        <textarea rows={2} maxLength={240} disabled={busy} value={draft[key] || ''}
          placeholder={example} onChange={e => onDraft({...draft, [key]:e.target.value})}/>
      </label>)}
      <label className="wb-field"><span>人工批注</span>
        <textarea rows={3} maxLength={800} value={draft.note || ''} disabled={busy}
          placeholder="例如，窗口只是人物手里的道具，镜头始终跟着人物。"
          onChange={e => onDraft({...draft, note:e.target.value})}/>
      </label>
      {error && <p role="alert" className="inline-error">{error}</p>}
      <div className="wb-evidence-actions">
        <button type="button" className="secondary" disabled={busy} onClick={() => onDraft(null)}>取消校正</button>
        <button type="button" className="primary" disabled={busy || !!error || !patch}
          onClick={() => onSave(patch)}>{busy ? '保存中…' : '保存本段'}</button>
      </div>
    </div>}
    {!!evidence.conflicts?.length && <div className="wb-ref-card">
      <strong>待核对的冲突 · {evidence.conflicts.length}</strong>
      {evidence.conflicts.map((item, i) => <div key={i}><p>{item.message}</p>{links(item.segments)}</div>)}
    </div>}
    {!!evidence.rules?.length && <details>
      <summary>查看表现规则和依据 · {evidence.rules.length} 条</summary>
      {evidence.rules.map(rule => <div className="wb-ref-card" key={rule.id}>
        <strong>{rule.when}</strong>
        <p>{rule.how}</p>
        {rule.exception && <small>例外情形 · {rule.exception}</small>}
        {links(rule.support)}
      </div>)}
    </details>}
  </div>;
}
