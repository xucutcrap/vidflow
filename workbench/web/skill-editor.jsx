import React, {useEffect, useState, useRef} from 'react';
import {poll, request} from './api';
import {Icon, SkeletonLines} from './ui';
import {CoverDesigner} from './cover-designer';
import {Monitor, useFilmPreview} from './film-preview';
import {FilmReadings} from './film-readings';
import {FilmArticleReview, FilmScriptReview} from './film-script-review';
import {Input, InputNumber} from 'antd';
import {File, Tabs, VoiceChoice, fileURL, Num, Pick, upload} from './skill-library';

const stages = {script: '文案', board: '分镜', key: '关键镜头', final: '成片'};
const uid = () => crypto.randomUUID().slice(0, 12);
const assetName = {voice: '旁白', music: '配乐', fx: '音效'};
function countShots(shots) {
  return shots.reduce((n, s) => n + (s.cinema?.length || 1), 0);
}

function Report({p}) {
  const r = p.report;
  const link = (file) => fileURL(p.id, p.output.replace('film.mp4', file));
  if (!r?.passed) return null;
  return (
    <details className="sk-report">
      <summary>验收报告 · r{r.revision} · 通过</summary>
      <div className="sk-stack">
        <div className="sk-line">
          <a href={link('report.json')} download>
            下载报告
          </a>
          <a href={link('subtitles.srt')} download>
            下载 SRT
          </a>
          {r.proof && (
            <a href={link('comparison.mp4')} download>
              右移 20 px 对照片
            </a>
          )}
        </div>
        <p>
          {r.gate?.summary} · {countShots(p.shots)} 镜 · {r.shots.reduce((a, s) => a + s.samples, 0)} 帧检查
          {r.loudness != null && ' · ' + r.loudness + ' LUFS · ' + r.truePeak + ' dBTP'}
        </p>
        {r.gate?.look?.map(([key, msg]) => (
          <p key={key} className="sk-warning">
            {msg}
          </p>
        ))}
        {r.proof && (
          <div className="sk-proof">
            {r.proof.map((row) => (
              <figure key={row.frame}>
                {['before', 'after'].map((key) => (
                  <a href={link(key + '-' + row.frame + '.png')} download key={key}>
                    <img
                      alt={key === 'before' ? '编辑前' : '编辑后'}
                      src={link(key + '-' + row.frame + '.png')}
                    />
                  </a>
                ))}
                <figcaption>
                  第 {row.frame} 帧 · {row.offset ? row.offset + ' px' : row.pixels + ' 变化像素'}
                </figcaption>
              </figure>
            ))}
          </div>
        )}
        {!r.reviews && <small>本机技术和画面检查。叙事、动作节奏与实际听感请原速复核。</small>}
        {r.reviews?.map((review, i) => (
          <pre key={i}>{JSON.stringify(review.issues, null, 2)}</pre>
        ))}
      </div>
    </details>
  );
}

function Thumbnail({p, shot, fallback}) {
  const [failed, setFailed] = useState(false);
  const sheet = p.output && p.report?.shots?.some((s) => s.id === shot.id);
  // Each exported contact sheet contains adjacent 180 × 320 frames.
  if (sheet && !failed)
    return (
      <img
        loading="lazy"
        alt=""
        src={fileURL(p.id, p.output.replace('film.mp4', shot.id + '.jpg'))}
        onError={() => setFailed(true)}
      />
    );
  if (fallback?.poster) return <img loading="lazy" alt="" src={fileURL(p.id, fallback.poster, 'clips')}/>;
  const file = p.previews[shot.id] || fallback?.file;
  return file ? (
    <video
      muted
      playsInline
      preload="metadata"
      src={fileURL(p.id, file, 'clips') + '#t=0.1'}
    />
  ) : (
    <Icon name="library" />
  );
}

function clockText(seconds) {
  const t = Math.max(0, Math.round(seconds));
  return [Math.floor(t / 60), t % 60].map(n => String(n).padStart(2, '0')).join(':');
}

function renderProgress(p) {
  if (p.status === 'running') return p.stage === '高清渲染' ? p.stageProgress : null;
  if (p.status === 'completed' || (p.status === 'review' && ['script', 'board'].includes(p.review))) return null;
  const done = p.shots.filter(s => p.previews[s.id]).length;
  if (!done) return null;
  const total = p.shots.length;
  const unit = p.shots.some(s => s.cinema?.length) ? '个分镜' : '镜';
  return {done, total, unit, percent: Math.floor(100 * done / total)};
}

function videoSpec(spec) {
  return `${spec.width} × ${spec.height} · ${spec.fps} fps`;
}

function FilmProgress({p, render}) {
  const running = p.status === 'running';
  const info = render || (running ? p.stageProgress || {} : p.boardProgress || {});
  const asr = p.stage === '本地转写录音';
  const percent = info.percent;
  const first = p.log[p.log.findLastIndex(event => event.stop || event.stage !== p.stage) + 1];
  const elapsed = clockText(Date.now() / 1000 - (first?.time || p.created));
  let label = p.stage;
  if (render) {
    label = <>高清渲染 · <span>{videoSpec(p.spec)}</span> · <span>已完成 {info.done} / {info.total} {info.unit}</span></>;
  } else if (running && asr) {
    label = !info.total ? '正在准备音频和识别模型' : !info.segments ? '正在识别第一段录音' :
      `已转写至 ${clockText(info.done)} / ${clockText(info.total)} · ${info.segments} 段`;
  } else if (info.cues && !info.total) {
    label = running ? `第 1 / 2 步 · 正在通读 ${info.cues} 条字幕，规划全片分镜` :
      `已保留 ${info.cues} 条字幕和时间点，等待继续规划`;
  } else if (info.title && info.total) {
    label = `${running ? '第 2 / 2 步 · ' : ''}已绘制 ${info.done} / ${info.total} 个分镜`;
    const operation = p.log.at(-1)?.operation;
    if (running && info.active?.length > 1) label += ' · ' + info.active.length + ' 个并行绘制中';
    if (running && operation) label += ` · ${operation}`;
    if (info.done < info.total) label += ` · ${info.title}（字幕 ${info.start}–${info.end}）`;
  } else if (running && info.unit) {
    label = `${p.stage} · 已完成 ${info.done} / ${info.total} ${info.unit}`;
  } else if (p.status === 'review' && p.review === 'script') {
    label = `已准备 ${p.script.length} 段文案，确认后开始制作分镜`;
  } else if (p.status === 'review' && p.review === 'board') {
    label = p.shots[0]?.cinema
      ? `已生成 ${p.shots.length} 个分镜 · ${countShots(p.shots)} 个镜头 · ${p.script.length} 条字幕`
      : `已生成 ${p.shots.length} 镜 · ${p.script.length} 段文案`;
  } else if (!running && p.timedVoice && !p.shots.length && p.approved.includes('script')) {
    label = `已保留 ${p.script.length} 段口播和字幕时间点，继续后按内容规划分镜`;
  }
  return (
    <div className="sk-line sk-status">
      <span role="status">{label}</span>
      {(running || render) && percent != null ? (
        <div className="sk-meter">
          <progress aria-label={render ? '高清渲染' : p.stage} max={100} value={percent} />
          <strong>{percent}%</strong>
        </div>
      ) : <span className="sk-space" />}
      {running && <small>本阶段已用 {elapsed}</small>}
      <small>{p.tokens.toLocaleString()} tokens</small>
    </div>
  );
}

function Timeline({p, shots, idx, choose, change, boards}) {
  const building = !p.shots.length;
  const grouped = building || !!shots[0]?.cinema;
  const strip = useRef(null);
  useEffect(() => {
    const list = strip.current;
    const active = list.children[idx];
    if (!active) return;
    const x = active.getBoundingClientRect().left - list.getBoundingClientRect().left;
    if (x < 0 || x + active.offsetWidth > list.clientWidth) list.scrollLeft += x - (list.clientWidth - active.offsetWidth) / 2;
  }, [idx, shots.length]);
  const move = (delta) => {
    const rows = [...shots];
    const [row] = rows.splice(idx, 1);
    rows.splice(idx + delta, 0, row);
    change(rows);
    choose(idx + delta, true);
  };
  const add = () => {
    const row = structuredClone(shots[idx]);
    row.id = uid();
    row.depends = [];
    change([...shots.slice(0, idx + 1), row, ...shots.slice(idx + 1)]);
    choose(idx + 1, true);
  };
  return (
    <div className="sk-timeline">
      <div className="sk-line">
        <h3>{grouped ? '分镜时间线' : '镜头时间线'}</h3>
        <small>
          {building ? (shots.length ? `${shots.length} 个分镜` : '等待分镜规划')
            : <>{grouped && `${shots.length} 个分镜 · `}{countShots(shots)} 镜</>}
          {!!shots.length && ` · ${shots.reduce((a, s) => a + Number(s.duration), 0).toFixed(2)} 秒`}
        </small>
        <span className="sk-space" />
        <button className="wb-ghost-btn" disabled={building || !idx} onClick={() => move(-1)}>
          前移
        </button>
        <button className="wb-ghost-btn" disabled={building || idx === shots.length - 1} onClick={() => move(1)}>
          后移
        </button>
        <button className="wb-ghost-btn" disabled={building} onClick={add}>
          复制插入
        </button>
        <button
          className="wb-ghost-btn sk-delete"
          disabled={building || shots.length < 2}
          onClick={() => {
            change(
              shots
                .filter((_, i) => i !== idx)
                .map((s) => ({...s, depends: s.depends.filter((d) => d !== shots[idx].id)})),
            );
            choose(Math.max(0, idx - 1), true);
          }}
        >
          {grouped ? '删除分镜' : '删除镜头'}
        </button>
      </div>
      <div className="sk-strip" ref={strip}>
        {shots.map((s, i) => (
          <button
            key={building ? i : s.id}
            title={s.title}
            aria-pressed={i === idx}
            onClick={() => choose(i)}
            style={{flexGrow: s.duration}}
          >
            <span className="sk-frame">
              <Thumbnail p={p} shot={s} fallback={boards[building ? i : p.shots.findIndex(item => item.id === s.id)]} />
            </span>
            <span className="sk-shot-info">
              <small>
                {String(i + 1).padStart(2, '0')} · {building ? boardState(p, i)
                  : <>{s.cinema && `${s.cinema.length} 镜 · `}{Number(s.duration).toFixed(2)} s</>}
              </small>
              <span>{s.title || s.objects?.find((o) => o.id === 'caption')?.text || s.voice || '无字幕'}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

function CinemaEditor({shot, fps, selected, choose, update, modify}) {
  const cut = shot.cinema[selected];
  const sub = shot.objects.find(o => o.id === 'caption');
  const texts = [sub.text, ...sub.following];
  const change = patch => update({
    cinema: shot.cinema.map((item, i) => i === selected ? {...item, ...patch} : item),
    ...(!selected && patch.camera ? {camera: patch.camera} : {}),
  });
  const setText = text => modify(selected
    ? {following: sub.following.map((line, i) => i + 1 === selected ? text : line)}
    : {text}, 'caption');
  return <>
    <div className="sk-line">
      <h3>{shot.title}</h3>
      <small>{shot.duration.toFixed(2)} 秒 · {shot.cinema.length} 个镜头</small>
    </div>
    <p className="sk-action">{shot.action}</p>
    <Pick label="子镜头" value={selected} onChange={choose}
      options={shot.cinema.map((item, i) => [i, `${i + 1} · ${(item.frame / fps).toFixed(2)} 秒 · ${texts[i]}`])} />
    <label className="sk-field">
      <span>本镜字幕</span>
      <Input value={texts[selected]} onChange={e => setText(e.target.value)} />
    </label>
    <div className="sk-grid">
      <Pick label="运镜" options={['切', '停', '缓推', '快推', '横移', '拉远']}
        value={cut.camera} onChange={camera => change({camera})} />
      <Num label="景别（倍）" value={cut.zoom} min={1} max={3} step={0.1} onChange={zoom => change({zoom})} />
    </div>
    <Pick label="画面焦点" value={cut.focus} onChange={focus => change({focus})}
      options={[[ '', '画面中心' ], ...shot.objects.filter(o =>
        !['native', 'asset'].includes(o.shape) && !cut.hide.includes(o.id)).map(o => [o.id, o.name])]} />
  </>;
}

function boardState(p, i) {
  const board = p.boardPreviews?.[i];
  if (board?.error) return '预览失败';
  if (board?.file) return '可播放';
  if (board?.id) return '合成中';
  if (p.boardProgress?.ready?.includes(i)) return '已绘制';
  const active = p.boardProgress?.active;
  return p.status === 'running' && (active ? active.includes(i) : i === p.boardProgress?.done) ? '绘制中' : '待绘制';
}

// Track gains are relative to the mixer's per-track defaults. Keep the
// last nonzero gain when muting so unmuting restores the same balance.
function TrackVolume({name, channel, tracks, change, fail, busy}) {
  const gain = channel + 'Db';
  const enabled = tracks[channel];
  const percent = enabled ? Math.round(1000 * 10 ** (tracks[gain] / 20)) / 10 : 0;
  function adjust(value) {
    if (value == null) return;
    if (value === 0) return change({[channel]: false});
    change({[channel]: true, [gain]: 20 * Math.log10(Math.max(.1, value) / 100)});
  }
  return <div className="sk-sound" role="group" aria-label={name}>
    <div className="sk-line">
      <h3>{name}</h3>
      <button className={'wb-ghost-btn' + (enabled ? '' : ' is-active')} type="button"
        aria-label={(enabled ? '静音' : '取消静音') + name} disabled={busy}
        onClick={() => change({[channel]: !enabled})}>
        <Icon name={enabled ? 'volume' : 'muted'} size={15}/>
        {enabled ? '静音' : '取消静音'}
      </button>
      <span className="sk-space"/>
      <File label={'替换' + name} accept="audio/*" disabled={busy}
        change={async file => {
          try {
            change({[channel]: true, [channel + 'File']: await upload(file)});
          } catch (e) {
            fail(e.message);
          }
        }}/>
    </div>
    <div className="sk-line">
      <input type="range" aria-label={name + '音量'} min="0" max={Math.max(200, percent)}
        disabled={busy} value={percent} aria-valuetext={enabled ? percent + '%' : '静音'}
        onChange={e => adjust(e.target.valueAsNumber)}/>
      <InputNumber aria-label={name + '音量百分比'} min={0} max={1000} precision={1}
        formatter={(value, info) => info.userTyping ? info.input : String(Number(value))}
        suffix="%" value={percent} disabled={busy} onChange={adjust}/>
    </div>
  </div>;
}

function FilmCover({p, player, busy, imageService, onOpenModelSettings}) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState(null);
  const basePath = `/api/films/${p.id}`;
  // A poll started before generation completed can still return the previous image.
  const result = saved && saved.coverRevision > (p.publication.coverRevision || '')
    ? {...p.publication, ...saved} : p.publication;
  return <>
    <button type="button" className="secondary sk-cover-button" aria-haspopup="dialog"
      disabled={busy} onClick={() => {
        if (player.playing) player.toggle();
        setOpen(true);
      }}>
      {result.coverFormat
        ? <img src={`${basePath}/cover.jpg?v=${result.coverRevision}`} alt=""/>
        : <Icon name="image" size={16}/>}
      定制封面
    </button>
    <CoverDesigner open={open} onClose={() => setOpen(false)} basePath={basePath}
      source={{output: p.output}} assets={result.frames} result={result}
      service={imageService} onGenerated={setSaved} onOpenModelSettings={onOpenModelSettings}/>
  </>;
}

function Project({p, act, busy, onLibrary, error, fail, imageService, onOpenModelSettings}) {
  // A replay can assign new IDs to identical layers. Only carry edits over
  // when the underlying shot is unchanged, never by timeline position alone.
  const draftKey = 'video-factory.board-draft.' + p.id;
  const [draft, set] = useState(() => {
    if (p.revision > 1) return null;
    try { return JSON.parse(sessionStorage.getItem(draftKey)); } catch { return null; }
  });
  useEffect(() => {
    try {
      if (draft?.partial) sessionStorage.setItem(draftKey, JSON.stringify(draft));
      else sessionStorage.removeItem(draftKey);
    } catch {
      fail('浏览器无法暂存修改，请保留当前标签页');
    }
  }, [draft, draftKey]);
  const [index, select] = useState(() =>
    p.trial && !p.output ? Math.max(0, p.shots.findIndex(s => s.scene === 'craft')) : 0,
  );
  const [panel, inspect] = useState('shot');
  const [target, pick] = useState('');
  const [message, write] = useState('');
  const [all, scope] = useState(false);
  const [model, allow] = useState(false);
  const [charge, confirm] = useState(false);
  const drag = useRef();
  const boards = p.boardPreviews || [];
  const building = !p.shots.length;
  const outline = p.boardOutline?.length ? p.boardOutline : boards;
  const originals = building ? outline.map((row, i) => boards[i]?.shot || row) : p.shots;
  const storyboard = building && !!(outline.length || p.boardProgress || p.approved.includes('script') ||
    (p.mode === 'auto' && p.script.length));
  const editing = storyboard && p.mode === 'staged';
  const sourceKey = s => JSON.stringify({...s, id: null});
  const conflict = !building && Object.entries(draft?.partial || {}).some(
    ([i, edit]) => !originals[i] || edit.source !== sourceKey(originals[i]));
  const shots = draft?.shots || (!draft?.partial ? originals : originals.map((s, i) => {
    const edit = draft.partial[i];
    return edit && s.objects && edit.source === sourceKey(s) ? {...edit.shot, id: s.id} : s;
  }));
  const tracks = draft?.tracks || p.tracks;
  const [cutIndex, selectCut] = useState(0);
  const player = useFilmPreview(p, shots, index, select, selectCut, pick);
  const {idx, sequence, go, board: preview, media: video} = player;
  const row = shots[idx];
  const shot = row?.objects && (!building || editing) ? row : null;
  const playable = boards.filter(b => b.file).length;
  const cut = Math.min(cutIndex, (shot?.cinema?.length || 1) - 1);
  function choose(i, structural = false) {
    const mode = !structural && (sequence || (building && !player.current.src)) ? 'sequence' : 'single';
    go(mode, i, 0, !structural && player.playing);
  }
  const chooseCut = i => {
    go(sequence ? 'sequence' : 'single', idx, shot.cinema[i].frame / p.spec.fps);
    selectCut(i);
  };
  const objects = shot?.cinema?.[cut]?.stage
    ? shot.objects.filter(item => !shot.cinema[cut].hide.includes(item.id))
    : shot?.objects;
  const o =
    objects?.find((o) => o.id === target) ||
    objects?.find((o) => o.id === 'hammer') ||
    objects?.[1];
  const dirty = !!draft;
  const patch = changes => set(prev => ({...prev, ...changes}));
  function changeSound(changes) {
    set(prev => {
      const tracks = {...(prev?.tracks || p.tracks), ...changes};
      if (Object.keys(tracks).every(k => tracks[k] === p.tracks[k])) {
        if (!prev?.shots && !Object.keys(prev?.partial || {}).length) return null;
        return {...prev, tracks: undefined};
      }
      return {...prev, tracks, ...(building && {partial: prev?.partial || {}})};
    });
  }
  function update(changes) {
    const next = {...shot, ...changes};
    if (building) {
      patch({partial: {...draft?.partial, [idx]: {source: sourceKey(originals[idx]), shot: next}}});
    } else {
      patch({shots: shots.map((s, i) => i === idx ? next : s)});
    }
  }
  const modify = (changes, id = o.id) =>
    update({objects: shot.objects.map((item) => (item.id === id ? {...item, ...changes} : item))});
  const send = async (action, data = {}) => {
    if (await act(action, {model, confirmCharge: charge, ...data})) {
      if (!['pause', 'resume', 'stop'].includes(action)) {
        player.reset();
        select(0);
        selectCut(0);
        set(null);
        write('');
      }
      confirm(false);
    }
  };
  function pointer(e) {
    if (sequence || !shot) return;
    const box = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * 1080,
      y = ((e.clientY - box.top) / box.height) * 1920;
    const time = video.current?.currentTime || 0;
    const progress = Math.min(1, time / shot.duration);
    const ease = progress * progress * (3 - 2 * progress);
    const hit = [...shot.objects].reverse().find((a) => {
      if (a.hidden || shot.cinema?.[cut].hide.includes(a.id)) return false;
      const ax = x - ((a.dx + (a.travel || 0) * ease) * 1080) / p.spec.width;
      const ay = y - ((a.dy + (a.rise || 0) * ease) * 1920) / p.spec.height;
      if (a.id === 'hammer' && a.animation === 'swing') {
        const angle = 0.34 + 0.33 * Math.sin((3.14 * (time * (a.beat || 1) - 0.72)) / 0.4);
        const localX = (ax - a.x) / a.scale + a.x - 670,
          localY = (ay - a.y) / a.scale + a.y - 680;
        const u = localX * Math.cos(angle) + localY * Math.sin(angle),
          v = localY * Math.cos(angle) - localX * Math.sin(angle);
        return (Math.abs(u) < 96 && v < -180 && v > -290) || (Math.abs(u) < 35 && v < 60 && v > -250);
      }
      return Math.abs(ax - a.x) < (a.w * a.scale) / 2 && Math.abs(ay - a.y) < (a.h * a.scale) / 2;
    });
    if (!hit) return;
    video.current?.pause();
    pick(hit.id);
    inspect('shot');
    drag.current = {x: e.clientX, y: e.clientY, box, hit};
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function move(e) {
    if (!drag.current) return;
    const {x, y, box, hit} = drag.current;
    modify(
      {
        dx: Math.round(hit.dx + ((e.clientX - x) * p.spec.width) / box.width),
        dy: Math.round(hit.dy + ((e.clientY - y) * p.spec.height) / box.height),
      },
      hit.id,
    );
  }
  const running = p.status === 'running';
  const review = p.status === 'review';
  const render = renderProgress(p);
  const needsCharge = p.needsCharge ?? (p.status === 'billing' || (p.pending && !running));
  async function derive(update) {
    try {
      const item = await request('/api/skills', {
        kind: 'project',
        project: p.id,
        revision: p.revision,
        update,
      });
      onLibrary(item.id);
    } catch (e) {
      fail(e.message);
    }
  }
  return (
    <section className="sk wb-workspace wb-page sk-film">
      <div className="sk-editor">
        <header className="sk-panel sk-line sk-film-head">
          <div className="sk-heading">
            <div className="sk-line">
              <h2>{p.name}</h2>
              <span className="sk-badge" data-state={p.status}>
                {p.status === 'billing' ? '重试待确认' : p.stage}
              </span>
              <small>r{p.revision}</small>
            </div>
            <div className="sk-line">
              <button className="text-button" onClick={() => onLibrary(p.skill)}>
                {p.skillName} · v{p.number}
              </button>
              <small>
                {p.boardProtocol === 'rust-1' ? 'FFrames · Rust · ' : p.spec.renderEngine === 'fframes' && 'FFrames · '}
                {!render && videoSpec(p.spec) + ' · '}
                {p.mode === 'auto' ? '全自动' : '分阶段审核'} ·{' '}
                {{quick: '快速', standard: '标准', fine: '精细'}[p.quality]} · 旁白 {p.speed} 倍
              </small>
            </div>
          </div>
          <span className="sk-space" />
          {review && <button className="primary" disabled={busy || dirty}
            onClick={() => send('approve', {step: p.review})}>
            确认{stages[p.review]}{p.review !== 'final' ? '并继续' : ''}
          </button>}
          {running ? (
            <button className="secondary" onClick={() => send('pause')}>
              暂停
            </button>
          ) : (
            !review &&
            p.status !== 'completed' && (
              <button className="primary" disabled={busy || (needsCharge && !charge)} onClick={() => send('resume')}>
                继续制作
              </button>
            )
          )}
          {['paused', 'stopped'].includes(p.status) && p.writing && !p.pending &&
            <button className="secondary" disabled={busy} onClick={() => send('cancel_writing')}>
              {p.script.length ? '返回原口播稿' : '返回核对原文'}
            </button>}
          {['paused', 'stopped'].includes(p.status) && p.audioInput && !p.audioTranscript && !p.pending &&
            p.script.length > 0 && <button className="secondary" disabled={busy} onClick={() => send('review_local')}>
              返回核对现有文字
            </button>}
          {['running', 'review', 'paused'].includes(p.status) && (
            <button className="secondary" onClick={() => send('stop')}>
              停止
            </button>
          )}
          {p.trial && p.status === 'completed' && (
            <button className="secondary" onClick={() => onLibrary(p.skill)}>
              <Icon name="palette" size={16} />
              查看上架确认
            </button>
          )}
          {p.publication && <FilmCover key={p.output} {...{p, player, busy, imageService, onOpenModelSettings}}/>}
          {p.output && (
            <a className="primary" href={fileURL(p.id, p.output) + '?download=1'}>
              <Icon name="download" size={16} />
              下载成片 r{p.outputs.at(-1).revision}
            </a>
          )}
          {p.status !== 'completed' && <FilmProgress p={p} render={render} />}
        </header>
        {(error || p.error) && (
          <div className="sk-warning" role="alert">
            {error || p.error}
          </div>
        )}
        {p.motionWarning && <div className="sk-warning" role="status">{p.motionWarning}</div>}
        {needsCharge && (
          <label>
            <input type="checkbox" checked={charge} onChange={(e) => confirm(e.target.checked)} />
            我已了解重新提交可能重复计费，同意继续
          </label>
        )}
        <div className="sk-panel sk-cut">
          <div className="sk-line sk-tools">
            {storyboard && !row && <h3>分镜编辑</h3>}
            {player.rows.length > 0 && <div className="source-type" role="group" aria-label="预览范围">
              <button aria-pressed={sequence} disabled={!player.continuous}
                onClick={() => go('sequence', 0, 0, player.playing)}>
                {player.output ? '全片' : '连续预览'}
              </button>
              <button aria-pressed={!sequence} onClick={() => go('single', idx)}>
                {shot?.cinema || storyboard ? '分镜' : '镜头'} {idx + 1}
              </button>
            </div>}
            {row && <small>
              {conflict ? '原分镜已变化，请撤销草稿后重新编辑'
                : building && dirty ? '修改已暂存在本页，分镜生成完毕后可保存并重渲染'
                : draft?.tracks && panel === 'sound'
                ? '当前预览仍使用上次保存的声音'
                : dirty ? '待保存 · 画面为上次渲染'
                : preview?.error && !player.current.src ? preview.error
                : !player.current.src && preview?.poster ? '分镜静帧'
                : building ? playable + ' / ' + player.rows.length + ' 个分镜可播放'
                : sequence ? (player.output ? '成片' : '分镜初稿') + ' · 播放时跟随时间线'
                : player.keyReview && p.previews[shot?.id]?.startsWith('mixed-') ? '关键镜头 · 正式画质'
                : '在画面上点选或拖动对象'}
            </small>}
            <span className="sk-space" />
            {!building && shot?.language === 'rust' && <a className="secondary wb-btn-sm"
              href={`/api/films/${p.id}/rust/${shot.id}`} download>下载本镜 Rust 源码</a>}
            {building && preview?.file && <a className="secondary wb-btn-sm"
              href={fileURL(p.id, preview.file, 'clips') + '?download=1'} download>下载本镜</a>}
            {(storyboard || shot) && <>
              <div className="sk-history-actions">
                <button
                  className="icon-button"
                  title="撤销"
                  aria-label="撤销"
                  disabled={busy || (!dirty && p.revision < 2)}
                  onClick={() => (dirty ? set(null) : send('undo'))}
                >
                  <Icon name="undo" size={16} />
                </button>
                <button
                  className="icon-button"
                  title="恢复"
                  aria-label="恢复"
                  disabled={busy || !p.redo.length || dirty}
                  onClick={() => send('redo')}
                >
                  <Icon name="redo" size={16} />
                </button>
              </div>
              <button
                className="secondary wb-btn-sm"
                disabled={building || !shot || dirty || busy}
                onClick={() => send('redraw', {shot: shot.id})}
              >
                {storyboard || shot?.cinema ? '重渲染本分镜' : '重渲染本镜'}
              </button>
              <button
                className={dirty ? 'primary wb-btn-sm' : 'secondary wb-btn-sm'}
                disabled={building || conflict || !shot || busy || (!dirty && running)}
                onClick={() => dirty ? send('edit', {shots, tracks: draft.tracks}) : send('export')}
              >
                {building || dirty ? '保存并重渲染' : '重新导出'}
              </button>
            </>}
          </div>
          <div className="sk-columns">
            <div className="sk-monitor">
              {player.current.src || preview?.poster ? (
                <Monitor p={p} player={player}>
                  {!sequence && o && player.current.src && (
                    <div
                      className="sk-hit"
                      onPointerDown={pointer}
                      onPointerMove={move}
                      onPointerUp={() => (drag.current = null)}
                      onPointerCancel={() => (drag.current = null)}
                    >
                      {(target || dirty) && <span
                        style={{
                          left: (o.x / 1080 + o.dx / p.spec.width) * 100 + '%',
                          top: (o.y / 1920 + o.dy / p.spec.height) * 100 + '%',
                          width: (o.w * o.scale) / 10.8 + '%',
                          height: (o.h * o.scale) / 19.2 + '%',
                        }}
                      />}
                    </div>
                  )}
                </Monitor>
              ) : storyboard ? (
                <div className="sk-board-pending">
                  <Icon name="library" size={32}/>
                  <small>{needsCharge ? '等待确认是否继续制作' : !running ? p.stage
                    : preview?.error ? '当前分镜暂无预览'
                    : row ? '绘制完成后将在这里显示画面' : '正在规划分镜'}</small>
                </div>
              ) : (
                <p>{needsCharge ? '等待确认是否继续制作' : p.stage + ' · 等待镜头预览'}</p>
              )}
            </div>
            <div className="sk-inspector">
              <Tabs
                label="工程工具"
                options={[
                  ['shot', storyboard || shot?.cinema ? '分镜属性' : '镜头属性'],
                  ...(!building || storyboard ? [['sound', '声音'], ['agent', 'Agent 修改']] : []),
                ]}
                value={panel}
                onChange={inspect}
              />
              <div className="sk-properties" key={panel}>
                {panel === 'shot' && (!shot || !o) && (
                  row ? <div className="sk-stack">
                    <div className="sk-line">
                      <h3>{row.title}</h3>
                      <small>{Number(row.duration).toFixed(2)} 秒 · 字幕 {outline[idx]?.start}–{outline[idx]?.end}</small>
                    </div>
                    <p className="sk-action">{row.action}</p>
                    <small>{boardState(p, idx)} · {editing && !preview?.file ? '绘制完成后可编辑本分镜' : '分镜全部生成后可编辑'}</small>
                  </div> : running && storyboard ? <SkeletonLines rows={6} label="正在规划分镜"/>
                    : <p className="sk-empty">生成分镜后可编辑镜头属性</p>
                )}
                {panel === 'shot' && shot && o && (
                  <div className="sk-stack">
                    {shot.cinema ? <CinemaEditor shot={shot} fps={p.spec.fps} selected={cut}
                      choose={chooseCut} update={update} modify={modify} /> : <>
                    <div className="sk-grid">
                      <Num
                        label="时长（秒）"
                        value={shot.duration}
                        min={0.25}
                        max={180}
                        step={0.05}
                        onChange={(duration) => update({duration})}
                      />
                      <Pick
                        label="运镜 / 转场"
                        options={['切', '停', '缓推', '快推', '横移', '拉远', '淡入', '淡出']}
                        value={shot.camera}
                        onChange={(camera) => update({camera})}
                      />
                    </div>
                    <label className="sk-field">
                      <span>旁白文案</span>
                      <Input
                        value={shot.voice}
                        disabled={!!tracks.voiceFile}
                        onChange={(e) => update({voice: e.target.value})}
                      />
                    </label>
                    </>}
                    <div className="sk-objects">
                      <div className="sk-line">
                        <Icon name="layers" size={16} />
                        <h3>画面对象</h3>
                        <small>{objects.length} 个</small>
                        <span className="sk-space" />
                        <label>
                          <input
                            type="checkbox"
                            checked={!!o.hidden}
                            onChange={(e) => modify({hidden: e.target.checked})}
                          />
                          隐藏所选
                        </label>
                      </div>
                      <Tabs
                        label="画面对象"
                        value={o.id}
                        options={objects.map((a) => [a.id, a.name + (a.hidden ? ' · 隐藏' : '')])}
                        onChange={(id) => {
                          if (sequence) go('single', idx, shot.cinema?.[cut]?.frame / p.spec.fps || 0);
                          pick(id);
                        }}
                      />
                    </div>
                    <div className="sk-grid sk-coordinates">
                      {[
                        ['dx', 'X 偏移', -4000, 4000, 1],
                        ['dy', 'Y 偏移', -4000, 4000, 1],
                        ['scale', '缩放', 0.01, 10, 0.05],
                        ['opacity', '透明度', 0, 1, 0.05],
                      ].map(([k, label, min, max, step]) => (
                        <Num
                          key={k}
                          {...{label, min, max, step}}
                          value={o[k]}
                          onChange={(v) => modify({[k]: v})}
                        />
                      ))}
                      {(!['native', 'illustration'].includes(o.shape) ||
                        o.id === 'hammer' ||
                        o.id === 'caption' ||
                        o.id.startsWith('house') ||
                        (o.id === 'bg' && shot.scene === 'craft')) && (
                        <label className="sk-field sk-color">
                          <span>颜色</span>
                          <input
                            type="color"
                            value={o.color || '#142e4a'}
                            onChange={(e) => modify({color: e.target.value})}
                          />
                        </label>
                      )}
                    </div>
                    {(o.text || o.id === 'caption' || o.shape === 'text' || o.id.startsWith('number')) && (
                      <div className="sk-grid">
                        {!(shot.cinema && o.id === 'caption') && <label className="sk-field">
                          <span>文字内容</span>
                          <Input
                            aria-label="文字内容"
                            value={o.text}
                            onChange={(e) => modify({text: e.target.value})}
                          />
                        </label>}
                        <Pick
                          label="字体"
                          options={[
                            ['sans', '苹方'],
                            ['song', '宋体'],
                            ['kai', '楷体'],
                          ]}
                          value={o.font}
                          onChange={(font) => modify({font})}
                        />
                      </div>
                    )}
                    {o.id !== 'caption' && (
                      <div className="sk-line">
                        <File
                          key={shot.id + o.id + o.asset}
                          label="替换素材"
                          accept="image/*,video/*"
                          change={async (file) => {
                            try {
                              modify({asset: await upload(file)});
                            } catch (x) {
                              fail(x.message);
                            }
                          }}
                        />
                        {o.asset && (
                          <button className="text-button" onClick={() => modify({asset: ''})}>
                            还原素材
                          </button>
                        )}
                        <span className="sk-space" />
                        <small>偏移量相对原动画，单位为像素</small>
                      </div>
                    )}
                  </div>
                )}
                {building && (panel === 'agent' || (panel === 'sound' && !editing)) &&
                  <p className="sk-empty">分镜全部生成后可{panel === 'agent' ? '发送修改要求' : '调整声音'}</p>}
                {panel === 'sound' && (!building || editing) && (
                  <div className="sk-mix">
                    {!building && p.readingSuggestions && <FilmReadings board p={p} rules={p.pronunciations}
                      lines={p.script.map(row => row.text)} busy={busy || dirty || running}
                      onOpen={() => video.current?.pause()} apply={pronunciations => send('revoice', {pronunciations})}/>}
                    <small>调整整片的音量平衡。100% 为各轨默认音量，0% 为静音。保存并重渲染后生效。</small>
                    {Object.entries(assetName).map(([channel, name]) => (
                      <TrackVolume key={channel} {...{channel, name, tracks, fail, busy}} change={changeSound}/>
                    ))}
                    {(tracks.voiceFile || p.voiceConfig) && <VoiceChoice enhanced={tracks.voiceEnhanced} disabled={busy || !tracks.voice}
                      onChange={voiceEnhanced => changeSound({voiceEnhanced})}/>}
                  </div>
                )}
                {panel === 'agent' && !building && (
                  <div className="sk-dialog sk-stack">
                    <h3>{all ? '跨镜修改' : (shot?.cinema ? '修改分镜 ' : '修改镜头 ') + (idx + 1)}</h3>
                    {p.feedback?.length > 0 && (
                      <div className="sk-feedback">
                        <small>上次修改</small>
                        <p>{p.feedback.at(-1).message}</p>
                      </div>
                    )}
                    <Input.TextArea
                      rows={4}
                      aria-label="修改要求"
                      placeholder="告诉 Agent 如何调整，例如，把锤子向右移动 20 像素"
                      value={message}
                      onChange={(e) => write(e.target.value)}
                    />
                    {dirty && <small>请先保存或撤销当前修改。</small>}
                    <div className="sk-line">
                      <label>
                        <input type="checkbox" checked={all} onChange={(e) => scope(e.target.checked)} />
                        跨镜修改
                      </label>
                      {!p.model && (
                        <label>
                          <input type="checkbox" checked={model} onChange={(e) => allow(e.target.checked)} />
                          授权模型处理复杂修改
                        </label>
                      )}
                      <button
                        className="primary"
                        disabled={busy || dirty || !message.trim() || (needsCharge && !charge)}
                        onClick={() => send('message', {message, selected: all ? '' : shot?.id})}
                      >
                        发送修改
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
          {(storyboard || shot) && <Timeline {...{p, shots, idx, choose, boards}} change={(shots) => patch({shots})} />}
        </div>
        <Report p={p} />
        {!building && !!shot && (
          <div className="sk-line">
            <button className="secondary" onClick={() => derive(false)}>
              另存为新 Skill
            </button>
            {p.skill !== 'free' && (
              <button className="secondary" onClick={() => derive(true)}>
                更新原 Skill 草稿
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

export function SkillEditor({id, onVoiceSettings, ...props}) {
  const [p, set] = useState(null);
  const [error, fail] = useState('');
  const [connection, disconnected] = useState('');
  const [busy, wait] = useState(false);
  const path = '/api/films/' + id;
  const accept = (next) => set((prev) => (!prev || prev.generation <= next.generation ? next : prev));
  useEffect(
    () =>
      poll(
        async (signal) => {
          const next = await request(path, null, signal);
          if (!signal.aborted) {
            disconnected('');
            accept(next);
          }
          const rendering = next.boardPreviews?.some(row => row.id && !row.file && !row.error);
          return next.status === 'running' || rendering ? 1200 : 4000;
        },
        1500,
        (e) => disconnected(e.message),
      ),
    [id],
  );
  async function act(action, data) {
    wait(true);
    fail('');
    try {
      const next = await request(path, {action, generation: p.generation, revision: p.revision, ...data});
      accept(next);
      return true;
    } catch (e) {
      fail(e.message);
      return false;
    } finally {
      wait(false);
    }
  }
  const preparingArticle = p && !p.timedVoice && ['article', 'url'].includes(p.kind) && (!p.script.length || p.writing);
  if (preparingArticle && (p.mode === 'staged' && ['review', 'running'].includes(p.status) ||
    !p.article && !p.pending && ['paused', 'stopped'].includes(p.status))) {
    return <FilmArticleReview {...{p, act, busy, error: error || connection}} />;
  }
  if (p?.review === 'script' && (p.status === 'review' || (p.status === 'running' && p.speechJob))) {
    return <FilmScriptReview key={id + p.transcriptionSource} {...{p, act, onVoiceSettings, busy: busy || !!p.speechJob, error: error || connection || p.error}} />;
  }
  return p ? (
    <Project key={id} {...{p, act, error: error || connection, fail, busy, ...props}} />
  ) : (
    <section className="wb-page">{error || connection || '正在读取工程…'}</section>
  );
}
