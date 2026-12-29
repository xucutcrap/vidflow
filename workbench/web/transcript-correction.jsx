import React, {useMemo, useState} from 'react';
import {Modal} from 'antd';
import {applyCorrections, compareScript, initialDecisions} from './transcript-correction.mjs';

function Excerpt({label, parts: [left, focus, right]}) {
  return <p><span>{label}</span><span>{left}<mark>{focus || (label === '原稿' ? '无此字' : '缺字')}</mark>{right}</span></p>;
}

function Difference({change, index, decision, update, play, disabled, result, formatTime}) {
  const {before, after, replacement, segment, start} = change;
  const {mode, value} = decision;
  const ignored = mode === 'ignored';
  const status = {pending: '待处理', script: replacement ? '已采用原稿' : '将删除', edited: value ? '手动修改' : '删除标记文字', ignored: '已忽略'}[mode];
  const missing = !before[1];
  return <article className="wb-proof-change" data-mode={mode}>
    <div className="wb-proof-meta">
      <strong>第 {segment + 1} 段</strong>
      <span>{status}</span>
      <button type="button" className="wb-transcript-play" onClick={() => play(segment)}>
        试听整句 · {formatTime ? formatTime(start) : start / 1000 + 's'}
      </button>
    </div>
    <Excerpt label="口播" parts={before}/>
    <Excerpt label="原稿" parts={after}/>
    {ignored ? <div className="wb-proof-ignored">保留当前口播
      <button type="button" className="text-button" disabled={disabled}
        onClick={() => update(decision.previous)}>撤销忽略</button>
    </div> : <div className="wb-proof-edit">
      <label className="wb-field">
        <span>{missing ? '补入' : '改为'}</span>
        <textarea aria-label={`第 ${index + 1} 处校对文字`} disabled={disabled} rows={1}
          placeholder={missing ? '在缺字处补入文字' : '留空将删除标记文字'} value={value}
          onChange={event => {
            const text = event.target.value.replace(/[\r\n]+/g, ' ');
            update({mode: text === before[1] ? 'pending' : 'edited', value: text});
          }}/>
      </label>
      <button type="button" className="secondary wb-btn-sm" disabled={disabled || mode === 'script'}
        onClick={() => update({mode: 'script', value: replacement})}>
        {replacement ? '采用原稿' : '删除多字'}
      </button>
      <button type="button" className="text-button" disabled={disabled}
        onClick={() => update({mode: 'ignored', previous: decision})}>忽略</button>
    </div>}
    {!ignored && mode !== 'pending' && result && <p className="wb-proof-result">
      <span>结果</span><span>{result}</span>
    </p>}
  </article>;
}

// Keep the reference and decisions in this tab only. Never reuse old offsets
// after a manual edit, timing adjustment or new transcription.
const signature = segments => JSON.stringify(segments.map(s => [
  s.start, s.end, s.words?.map(w => [w.id, w.text, w.begin_time, w.end_time]) ?? s.text.trim(),
]));

export function TranscriptCorrection({segments, onSave, storageKey, locked, play, pause, initialScript = '', formatTime}) {
  const key = 'video-factory.proof.' + storageKey;
  const [saved, setSaved] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem(key)); } catch { return null; }
  });
  const [open, setOpen] = useState(false);
  const [script, setScript] = useState(saved?.script ?? initialScript);
  const [previous, setPrevious] = useState(null);
  const [preview, setPreview] = useState(null);
  const [decisions, setDecisions] = useState([]);
  const [filter, setFilter] = useState('all');
  const [editing, setEditing] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const fingerprint = useMemo(() => signature(segments), [segments]);
  const current = saved?.after === fingerprint ? saved : null;
  const result = useMemo(() => {
    if (!preview) return null;
    try { return {segments: applyCorrections(preview.base, preview, decisions)}; }
    catch (err) { return {error: err.message}; }
  }, [preview, decisions]);
  const changes = preview?.changes || [];
  const pending = decisions.filter(d => d.mode === 'pending').length;
  const ignored = decisions.filter(d => d.mode === 'ignored').length;
  const modified = decisions.length - pending - ignored;
  const disabled = locked || saving;
  const filters = [
    ['all', '全部', changes.length], ['pending', '待处理', pending],
    ['modified', '已修改', modified], ['ignored', '已忽略', ignored],
  ];
  const visible = decisions.map(({mode}, i) => filter === 'all' || i === editing ||
    (filter === 'modified' ? ['script', 'edited'].includes(mode) : mode === filter));

  function close() {
    pause();
    setOpen(false);
    setPrevious(null);
    setPreview(null);
    setError('');
  }

  function compare() {
    try {
      const resume = previous?.script === script && previous.fingerprint === fingerprint
        ? previous : current?.script === script ? current : null;
      const base = resume?.base ?? segments;
      const result = compareScript(base, script);
      setPreview({...result, base, fingerprint});
      setDecisions(resume?.decisions ?? initialDecisions(result));
      setFilter('all');
      setEditing(null);
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }

  async function save(undo = false) {
    pause();
    setSaving(true);
    setError('');
    try {
      if (!undo && preview.fingerprint !== fingerprint) throw new Error('口播文字已更新，请重新对比原稿。');
      const next = undo ? current.base : result.segments;
      const record = undo ? null : {base: preview.base, after: signature(next), script, decisions, modified, ignored};
      if (!await onSave(next)) throw new Error('保存失败，请重试。');
      setSaved(record);
      try {
        if (record) sessionStorage.setItem(key, JSON.stringify(record));
        else sessionStorage.removeItem(key);
      } catch { /* The project transcript was saved even without browser storage. */ }
      close();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  return <>
    <div className="wb-proof-actions">
      <button type="button" className="secondary wb-btn-sm" disabled={disabled} onClick={() => {
        setOpen(true);
        if (current?.script === script) compare();
      }}>用原稿校对</button>
      {current && <>
        <span role="status">已保存 · 修改 {current.modified} 处 · 忽略 {current.ignored} 处</span>
        <button type="button" className="text-button" disabled={disabled} onClick={() => save(true)}>撤销校对</button>
      </>}
    </div>
    {!open && error && <p className="inline-error" role="alert">{error}</p>}
    <Modal className="wb-rewrite wb-proof" title="用原稿校对" open={open} centered width={740}
      footer={null} onCancel={close} closable={!saving} mask={{closable: !preview && !saving}} keyboard={!saving}>
      {!preview ? <div className="wb-proof-input">
        <label className="wb-field">
          <span>口播原稿</span>
          <textarea aria-label="口播原稿" rows={9} placeholder="粘贴完整原稿，无需按字幕分段" value={script}
            onChange={event => {setScript(event.target.value); setError('');}}/>
        </label>
        <p className="wb-muted-copy">在本机对比全文。下一步可以试听、改字或忽略差异，保存后才会更新字幕。</p>
      </div> : !changes.length ?
        <p role="status" className="wb-proof-input">口播文字与原稿一致，无需修改。</p> : <>
        <div className="wb-proof-summary">
          <div className="wb-proof-filters" role="group" aria-label="筛选校对结果">
            {filters.map(([id, label, count]) => <button type="button" key={id} aria-pressed={filter === id}
              onClick={() => {setFilter(id); setEditing(null);}}>{label} {count}</button>)}
          </div>
          <p>{changes.some(change => change.suggested) && '部分短错词已预填。'}试听后直接改字，或点「采用原稿」。点「忽略」保留原话。</p>
        </div>
        <div className="wb-rewrite-scroll" key={filter} aria-label="口播差异" tabIndex={0}>
          {!visible.some(Boolean) && <p className="wb-proof-empty">
            {filter === 'pending' ? '全部处理完了，可以保存校对。' : '这里暂时没有差异。'}
          </p>}
          {changes.map((change, i) => !visible[i] ? null :
            <Difference key={i} change={change} index={i} decision={decisions[i]} play={play} disabled={disabled} formatTime={formatTime}
              result={result.segments && (result.segments.slice(change.segment, change.lastSegment + 1)
                .map(row => row.words?.map(word => word.text).join('') ?? row.text).join(' / ') || '整段留空')}
              update={decision => {
                // Keep the editor mounted throughout Chinese IME composition.
                setEditing(['pending', 'edited'].includes(decision.mode) ? i : null);
                setDecisions(items => items.map((item, j) => j === i ? decision : item));
                setError('');
              }}/>)}
        </div>
      </>}
      {(error || result?.error) && <p className="inline-error" role="alert">{error || result.error}</p>}
      <div className="wb-rewrite-footer">
        {preview && <button type="button" className="text-button" disabled={saving}
          onClick={() => {
            pause();
            setPrevious({script, fingerprint, base: preview.base, decisions});
            setPreview(null);
            setError('');
          }}>修改原稿</button>}
        <span role="status">{!preview ? `${script.trim().length} 字` : !!changes.length &&
          `将修改 ${modified} 处 · 忽略 ${ignored} 处${pending ? ' · 未处理的保留原话' : ''}`}</span>
        {!!changes.length && <button type="button" className="text-button" onClick={pause}>暂停试听</button>}
        <button type="button" className="secondary" disabled={saving} onClick={close}>{preview && !changes.length ? '关闭' : '取消'}</button>
        {!preview ? <button type="button" className="primary" disabled={disabled || !script.trim()}
          onClick={compare}>对比原稿</button> : !!changes.length &&
          <button type="button" className="primary" disabled={disabled || !!result.error || (!modified && !ignored && !current)}
            onClick={() => save()}>{saving ? '保存中…' : '保存校对'}</button>}
      </div>
    </Modal>
  </>;
}
