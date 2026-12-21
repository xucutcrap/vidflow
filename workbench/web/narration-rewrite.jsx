import React, {useEffect, useState} from 'react';
import {Modal} from 'antd';
import {Icon} from './ui';
import {referenceSelection} from './reference-evidence.mjs';

export const rewriteKey = id => 'video-factory.rewrite.' + id;
const pending = new Map();
const words = text => text.replace(/[^\p{L}\p{N}]/gu, '');
const count = text => Array.from(text.replace(/\s/g, '')).length;

function readDraft(id, transcriptId, size) {
  try {
    const saved = JSON.parse(localStorage.getItem(rewriteKey(id)));
    if (saved?.transcriptId === transcriptId && saved?.texts?.length === size &&
        Array.isArray(saved.texts) && saved.texts.every(t => typeof t === 'string')) {
      const omitted = Array.isArray(saved.omitted) ? saved.omitted.filter(i => Number.isInteger(i) && i >= 0 && i < size) : [];
      return {...saved, omitted};
    }
  } catch {}
  return {transcriptId, mode: 'natural', keep: '', texts: null, omitted: []};
}

function saveDraft(id, draft) {
  try {
    localStorage.setItem(rewriteKey(id), JSON.stringify(draft));
    return true;
  } catch { return false; }
}

export function NarrationRewrite({analysis, request, modelId, onOpenSettings, onCreated, usable,
  onSeek, videoRef, formatDuration, disabled, onRefresh}) {
  const {id, transcriptId} = analysis;
  const segments = analysis.rewriteParts || [];
  const clips = analysis.transcript?.segments || [];
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [draft, setDraft] = useState(() => readDraft(id, transcriptId, segments.length));
  const [previous, setPrevious] = useState(null);
  const [task, setTask] = useState(() => pending.get(id));
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(true);
  const [copied, setCopied] = useState(false);
  const [production, setProduction] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const {texts, mode, keep, omitted} = draft;
  const busy = !!task || !!production;
  const selectedTexts = texts?.map((line, index) => omitted.includes(index) ? '' : line.trim());
  const retained = selectedTexts?.filter(Boolean) || [];
  const source = segments.map(s => s.text).join('\n\n');
  const narration = retained.join('\n\n');

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !open) return;
    const sync = () => setPlaying(!video.paused);
    sync();
    video.addEventListener('play', sync);
    video.addEventListener('pause', sync);
    return () => {
      video.removeEventListener('play', sync);
      video.removeEventListener('pause', sync);
    };
  }, [open, videoRef]);

  // A request may finish while the user is looking at a different reference or tab.
  useEffect(() => {
    if (!task) return;
    let active = true;
    task.result.then(result => {
      if (!active) return;
      setTask(null);
      if (result.error) { setError(result.error); return; }
      setPrevious(task.before.texts ? task.before : null);
      setDraft(result.draft);
      setSaved(result.saved);
      setCopied(false);
    });
    return () => { active = false; };
  }, [task]);

  if (!clips.length) return <div className="wb-ref-card">
    <span>口播转写</span><p>缺少口播转写，请重新拆解。</p>
  </div>;

  function update(next) {
    if (next.texts !== texts || next.omitted !== omitted) setPrevious(null);
    setDraft(next);
    if (next.texts) setSaved(saveDraft(id, next));
    setError('');
    setCopied(false);
  }

  function generate(index) {
    if (busy || pending.has(id)) return;
    setError('');
    const result = request(`/api/douyin/downloads/${id}/analysis/rewrite`, {transcriptId, mode, keep, modelId, index})
      .then(res => {
        const next = {...draft, texts: texts ? [...texts] : []};
        for (const row of res.segments) {
          if (!omitted.includes(row.id)) next.texts[row.id] = row.text;
        }
        return {draft: next, saved: saveDraft(id, next)};
      })
      .catch(err => ({error: err.message || '改写未完成，请重试。'}))
      .finally(() => {
        pending.delete(id);
        onRefresh();
      });
    const nextTask = {result, index, before: draft};
    pending.set(id, nextTask);
    setTask(nextTask);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(narration);
      setCopied(true);
      setError('');
    } catch { setError('无法访问剪贴板，请在改写稿中选中文字手动复制。'); }
  }

  async function create() {
    if (creating || !selectedTexts) return;
    setCreating(true);
    setCreateError('');
    try {
      const job = await request('/api/jobs', {
        ...referenceSelection(id, analysis), productionMode: production, referenceRewrite: {transcriptId, texts: selectedTexts},
      });
      onCreated(job);
    } catch (err) { setCreateError(err.message); }
    finally { setCreating(false); }
  }

  const long = count(source) > 180;
  const preview = long && !expanded;
  const generateButton = modelId
    ? <button type="button" className={texts ? 'secondary wb-btn-sm' : 'primary'}
        disabled={busy || disabled} onClick={() => generate()}>
        {task && task.index == null ? '改写中…' : texts ? '重新改写' : '改写口播'}
      </button>
    : <button type="button" className="secondary wb-btn-sm"
        onClick={() => { setOpen(false); onOpenSettings(); }}>配置改写模型</button>;

  function timecode(clip) {
    return <button type="button" className="text-button wb-mono wb-rewrite-time" title="从这里播放原片"
      onClick={() => onSeek(clip.start)}>{formatDuration(clip.start)}–{formatDuration(clip.end)}</button>;
  }

  function close() {
    if (creating) return;
    if (production) { setProduction(''); return; }
    setOpen(false);
    setCopied(false);
  }

  return <>
    <div className="wb-ref-card wb-rewrite-entry">
      <div className="wb-ref-section-head">
        <span>口播转写</span>
        {!!segments.length && <button type="button" className="text-button" onClick={() => setOpen(true)}>
          <Icon name="rewrite" size={14}/>{task ? '改写中…' : texts ? '继续编辑' : 'AI 改写'}
        </button>}
      </div>
      {preview ? <p>{timecode(clips[0])} {Array.from(clips[0].text).slice(0, 120).join('')}…</p>
        : clips.map((clip, i) => <p key={i}>{timecode(clip)} {clip.text}</p>)}
      {long && <button type="button" aria-expanded={expanded} className="text-button"
        onClick={() => setExpanded(!expanded)}>{expanded ? '收起转写' : '展开全文'}</button>}
    </div>

    <Modal className="wb-rewrite" open={open} centered width={700} footer={null}
      title={<div className="wb-rewrite-title"><Icon name="rewrite" size={19}/>口播改写
        <span>原稿 {count(source)} 字{texts && ` · 改写稿 ${count(narration)} 字`}</span>
      </div>}
      onCancel={close} closable={!creating} keyboard={!creating}>
      <div className="wb-rewrite-toolbar">
        <div className="source-type" role="group" aria-label="改写幅度">
          {[['light', '轻改'], ['natural', '自然改写']].map(([value, label]) =>
            <button type="button" disabled={busy} key={value} aria-pressed={mode === value}
              onClick={() => update({...draft, mode: value})}>{label}</button>)}
        </div>
        <label>保留词<input type="text" aria-label="保留词" maxLength={200} disabled={busy}
          placeholder="可选，多个词用逗号分隔" value={keep}
          onChange={e => update({...draft, keep: e.target.value})}/></label>
        {texts && generateButton}
      </div>
      {!texts && <p className="wb-rewrite-note">{mode === 'light'
        ? '微调措辞和语序，尽量贴近原句的节奏。'
        : '换用自然的口语表达，保留开场、论证顺序和结尾。'}</p>}
      {texts && <p className="wb-rewrite-note">删除或留空的段落会跳过，可只用保留的部分创作。</p>}

      <div className="wb-rewrite-scroll" aria-label="口播内容" tabIndex={0}>
        {!texts ? clips.map((clip, i) => <div className="wb-rewrite-source" key={i}>
          {timecode(clip)}<p>{clip.text}</p>
        </div>) : segments.map((segment, i) => {
          const firstInWindow = segments[i - 1]?.window !== segment.window;
          const removed = omitted.includes(i);
          return <div key={i} className="wb-rewrite-part">
            <div className="wb-rewrite-meta">
              <strong>第 {i+1} 段</strong>
              {firstInWindow && timecode(clips[segment.window])}
              <span>{removed ? '已删除' : `${count(segment.text)} → ${count(texts[i])} 字`}</span>
              {!removed && words(segment.text) === words(texts[i]) && <em>措辞未变</em>}
              {modelId && !removed && <button type="button" className="text-button" disabled={busy || disabled}
                onClick={() => generate(i)}>{task?.index === i ? '改写中…' : '重写这段'}</button>}
              <button type="button" className="text-button" disabled={busy}
                aria-label={`${removed ? '恢复' : '删除'}第 ${i+1} 段改写稿`}
                onClick={() => update({...draft, omitted: removed ? omitted.filter(index => index !== i) : [...omitted, i]})}>
                {removed ? '恢复此段' : '删除此段'}
              </button>
            </div>
            <div className="wb-rewrite-pair">
              <div><strong>原稿</strong><p>{segment.text}</p></div>
              {removed ? <div><strong>改写稿</strong><p>已从本次创作中移除。</p></div> : <label><strong>改写稿</strong>
                <textarea aria-label={`第 ${i+1} 段改写稿`} rows={3} value={texts[i]} disabled={busy}
                  onChange={e => update({...draft, texts: texts.map((t, j) => i === j ? e.target.value : t)})}/>
              </label>}
            </div>
          </div>;
        })}
      </div>
      {(production ? createError : error) && <p role="alert" className="inline-error">{production ? createError : error}</p>}
      {production ? <div className="wb-rewrite-footer">
        <span>{retained.length ? `沿用参考片风格，使用 ${retained.length} 段口播` : '创建空白口播稿，进入项目后可补写'}</span>
        <div className="source-type" role="group" aria-label="口播方式">
          {[['ai_voice', 'AI 配音'], ['live_host', '真人口播']].map(([value, label]) =>
            <button type="button" key={value} disabled={creating} aria-pressed={production === value}
              onClick={() => setProduction(value)}>{label}</button>)}
        </div>
        <button type="button" className="secondary" disabled={creating} onClick={close}>返回</button>
        <button type="button" className="primary" disabled={creating} onClick={create}>{creating ? '创建中…' : '创建项目'}</button>
      </div> : <div className="wb-rewrite-footer">
        <button type="button" className="wb-ghost-btn" onClick={() => {
          const video = videoRef.current;
          if (video?.paused) video.play().catch(() => setError('无法播放，请检查原片。'));
          else video?.pause();
        }}><Icon name={playing ? 'pause' : 'play'} size={13}/>{playing ? '暂停原片' : '播放原片'}</button>
        <span role="status">{task ? '正在改写，可关闭弹窗' : !texts ? '' : !saved ? '存储失败，请及时复制'
          : retained.length ? `保留 ${retained.length} / ${segments.length} 段 · 已保存到本机` : '当前改写稿为空，可创建项目后补写'}</span>
        {texts ? <>
          {previous && <button type="button" className="text-button" disabled={busy}
            onClick={() => update(previous)}>撤销改写</button>}
          <button type="button" className="secondary" disabled={busy || !narration}
            onClick={copy}>{copied ? '已复制' : '复制全文'}</button>
          {usable && <button type="button" className="primary" disabled={busy}
            onClick={() => { setCreateError(''); setProduction('ai_voice'); }}>用此稿创作</button>}
        </> : generateButton}
      </div>}
    </Modal>
  </>;
}
