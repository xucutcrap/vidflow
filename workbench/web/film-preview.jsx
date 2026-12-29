import React, {useEffect, useRef, useState} from 'react';
import {Icon} from './ui';
import {fileURL} from './skill-library';

const clock = seconds => [Math.floor(seconds / 60), Math.floor(seconds % 60)]
  .map(n => String(n).padStart(2, '0')).join(':');

function offsets(rows) {
  let time = 0;
  return rows.map(row => {
    const start = time;
    time += Number(row.duration);
    return start;
  });
}

// A growing reel is published under a new URL. Keep the current decoder and
// its clock until playback finishes or the user explicitly changes the source.
export function useFilmPreview(p, rows, index, select, selectCut, pick) {
  const [mode, setMode] = useState(null);
  const [stream, pin] = useState(null);
  const [playing, play] = useState(false);
  const [problem, report] = useState(null);
  const media = useRef(null);
  const pending = useRef(null);
  const boards = p.boardPreviews || [];
  const starts = offsets(rows);
  const idx = Math.max(0, Math.min(index, rows.length - 1));
  const originalIndex = i => p.shots.length ? p.shots.findIndex(s => s.id === rows[i]?.id) : i;
  const board = boards[originalIndex(idx)];
  const aligned = !p.shots.length || (rows.length === p.shots.length &&
    rows.every((s, i) => s.id === p.shots[i].id && s.duration === p.shots[i].duration));
  const reel = aligned && p.boardReel;
  const output = aligned && p.outputs.at(-1)?.revision === p.revision ? p.output : null;
  const continuous = !!(output || reel);
  const keyReview = p.status === 'review' && p.review === 'key';
  const initial = keyReview || (p.trial && !output) ? 'single' : 'sequence';
  const view = stream?.mode || mode || initial;
  function source(kind, i) {
    if (kind === 'sequence') {
      if (output) return {mode: kind, src: fileURL(p.id, output), count: rows.length};
      if (reel && i < reel.count) return {mode: kind, src: fileURL(p.id, reel.file, 'clips'), count: reel.count};
    }
    const rendered = p.previews[rows[i]?.id];
    const draft = boards[originalIndex(i)]?.file;
    const file = rendered?.startsWith('mixed-') ? rendered : draft || rendered;
    return {mode: kind, src: file && fileURL(p.id, file, 'clips'), count: 0};
  }
  const current = stream || source(view, idx);
  function go(kind, i, offset = 0, autoplay = false) {
    const next = source(kind, i);
    const time = (next.count ? starts[i] : 0) + offset;
    const el = media.current;
    if (el && !autoplay) el.pause();
    pending.current = null;
    if (next.src && el && next.src === current.src && el.readyState) {
      el.currentTime = time;
    } else if (next.src) pending.current = time;
    select(i);
    pick('');
    selectCut(0);
    setMode(kind);
    pin(autoplay && next.src ? next : null);
    play(!!(autoplay && next.src));
  }
  function sync(seconds) {
    const i = current.count
      ? Math.max(0, Math.min(current.count - 1, starts.findLastIndex(t => t <= seconds + .0001)))
      : idx;
    if (i !== idx) {
      select(i);
      pick('');
    }
    const local = seconds - (current.count ? starts[i] : 0);
    const frame = Math.floor(local * p.spec.fps + .001);
    selectCut(Math.max(0, rows[i]?.cinema?.findLastIndex(item => item.frame <= frame) ?? 0));
  }
  function ended() {
    const next = current.count || idx + 1;
    if (view !== 'single' && next < rows.length && source(view, next).src) {
      go(view, next, 0, true);
    } else {
      play(false);
      pin(null);
    }
  }
  function toggle() {
    if (!current.src) return;
    if (media.current?.ended) return go(view, view === 'single' ? idx : 0, 0, true);
    if (!playing) pin(current);
    play(!playing);
  }
  useEffect(() => {
    const el = media.current;
    if (!el) return;
    if (playing) report(null);
    if (!playing) el.pause();
    else el.play().catch(e => {
      if (media.current === el && e.name !== 'AbortError') {
        report('无法播放，请重新选择片段');
        play(false);
        pin(null);
      }
    });
  }, [playing, current.src]);
  function reset() {
    media.current?.pause();
    pending.current = null;
    play(false);
    pin(null);
    setMode(null);
  }
  const start = current.count ? starts[idx] : 0;
  return {media, pending, playing, toggle, current, start, problem, sync, ended, go, reset,
    board, rows, idx, keyReview, continuous, output, sequence: !!current.count};
}

export function Monitor({p, player, children}) {
  const {media, pending, current, board, playing, toggle, sync, ended, rows, idx} = player;
  const {src} = current;
  const poster = board?.poster && fileURL(p.id, board.poster, 'clips');
  const [position, seek] = useState(0);
  const [length, setLength] = useState(0);
  const [muted, mute] = useState(false);
  const [fullscreen, expand] = useState(false);
  const [error, fail] = useState('');
  const wrapper = useRef(null);
  useEffect(() => {
    const change = () => expand(document.fullscreenElement === wrapper.current);
    document.addEventListener('fullscreenchange', change);
    return () => document.removeEventListener('fullscreenchange', change);
  }, []);
  const resize = async () => {
    try {
      if (fullscreen) await document.exitFullscreen();
      else if (wrapper.current.requestFullscreen) await wrapper.current.requestFullscreen();
      else media.current.webkitEnterFullscreen();
    } catch {
      fail('当前浏览器无法全屏预览');
    }
  };
  return <div className="sk-player" ref={wrapper}>
    <div className="sk-view">
      <div className="sk-screen" style={{'--ratio': p.spec.width / p.spec.height}}>
        {src && <video key={src} ref={media} src={src} muted={muted} playsInline preload="auto"
          poster={poster || undefined} aria-label="工程预览"
          onLoadedMetadata={e => {
            const el = e.currentTarget;
            setLength(el.duration);
            const time = pending.current ?? player.start;
            if (time) el.currentTime = time;
            pending.current = null;
            seek(el.currentTime);
            fail('');
          }}
          onTimeUpdate={e => {
            const time = e.currentTarget.currentTime;
            seek(time);
            sync(time);
          }}
          onEnded={ended}
          onError={() => fail('无法载入预览，请检查镜头文件')}
          onClick={toggle}/>}
        {!src && poster && <img className="live-still" src={poster} alt={rows[idx]?.title || '分镜静帧'}/>}
        {!fullscreen && !playing && children}
      </div>
      {src && (error || player.problem) && <span role="alert">{error || player.problem}</span>}
    </div>
    {src && <div className="sk-transport">
      <button aria-label={playing ? '暂停播放' : '播放预览'} onClick={toggle}>
        <Icon name={playing ? 'pause' : 'play'} size={16}/>
      </button>
      <span>{clock(position)} / {clock(length)}</span>
      <input type="range" aria-label="播放进度" min={0} max={length} step={1 / p.spec.fps}
        value={position} onChange={e => {
          const time = Number(e.target.value);
          media.current.currentTime = time;
          seek(time);
          sync(time);
        }}/>
      <button aria-label={muted ? '取消静音' : '静音'} onClick={() => mute(!muted)}>
        <Icon name={muted ? 'muted' : 'volume'}/>
      </button>
      <button aria-label={fullscreen ? '退出全屏' : '全屏预览'} onClick={resize}>
        <Icon name={fullscreen ? 'minimize' : 'maximize'}/>
      </button>
    </div>}
  </div>;
}
