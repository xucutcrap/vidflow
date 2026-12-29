import React, {memo, useEffect, useRef, useState} from 'react';
import {FilmReadings, spokenLine} from './film-readings';
import {TranscriptCorrection} from './transcript-correction';
import {Icon, ModelSettingsLink, SkeletonLines} from './ui';
import {ArticleDurationHint, Pick, RenderEnginePicker, validArticleSeconds, VoiceChoice, VoicePicker, voiceSpeeds} from './skill-library';
import {Modal, Popover} from 'antd';

function ArticleSource({p, busy, act}) {
  const article = p.article;
  return <aside className="wb-pane wb-pane-left wb-source-ref-pane film-source" aria-label="原文对照">
    <header className="wb-pane-header">
      <h2 className="wb-pane-title">{p.script.length ? '原文对照' : '核对原文'}</h2>
      {article?.url && <a className="text-button" href={article.url} target="_blank" rel="noreferrer">查看原文</a>}
    </header>
    {article ? <>
      {article.url && <h3 className="wb-ref-title">{article.title}</h3>}
      <span className="wb-muted">{article.byline && article.byline + ' · '}已提取 {Array.from(article.text).length.toLocaleString('zh-CN')} 字</span>
      <div className="wb-ref-body">{article.text}</div>
    </> : p.script.length ? <>
      <p className="wb-muted-copy">旧项目未保存原文。重新提取不会修改现有口播稿。</p>
      <button className="secondary" disabled={busy} onClick={() => act('load_article')}>{busy ? '正在提取…' : '提取原文'}</button>
    </> : <SkeletonLines rows={6} label="正在提取原文…"/>}
  </aside>;
}

function ScriptSettings({p, busy, act, error, dirty}) {
  const [brief, setBrief] = useState(p.writing?.brief ?? p.brief);
  const [seconds, setSeconds] = useState(p.writing?.seconds ?? p.seconds);
  const valid = validArticleSeconds(seconds);
  const rewrite = p.script.length > 0;
  const running = p.status === 'running' && !p.speechJob;
  const locked = busy || running || !p.article;
  function generate() {
    const submit = () => act('generate_script', {brief, seconds});
    if (!rewrite) return submit();
    Modal.confirm({title: '重新生成口播稿？', content: '生成成功后将替换当前口播稿，原文会保留。',
      okText: '重新生成', cancelText: '取消', onOk: submit});
  }
  return <>
    <header className="wb-pane-header"><h2 className="wb-pane-title">口播稿设置</h2></header>
    <label className="wb-field">
      <span>目标时长（秒）</span>
      <input type="number" min="2" max="1800" value={seconds} disabled={locked}
        onChange={e => setSeconds(e.target.value === '' ? '' : Number(e.target.value))}/>
    </label>
    <ArticleDurationHint seconds={seconds}/>
    <label className="wb-field">
      <span>写稿要求（可选）</span>
      <textarea rows={5} maxLength={500} disabled={locked} value={brief} onChange={e => setBrief(e.target.value)}
        placeholder="例如，保留原文中的关键数字，用一个具体问题开场。"/>
    </label>
    <p className="wb-muted-copy">{dirty ? '请先保存改动，再重新生成。' : '生成时将原文和写稿要求发送至所选模型，可能产生费用。'}</p>
    {error && <p className="inline-error" role="alert">{error}</p>}
    <button className={rewrite ? 'secondary' : 'primary'} disabled={locked || dirty || !valid} onClick={generate}>
      {running ? (p.article ? '正在生成口播稿…' : '正在提取原文…') : rewrite ? '重新生成口播稿' : '生成口播稿'}
    </button>
    {running && <button className="secondary" disabled={busy} onClick={() => act('pause')}>暂停</button>}
  </>;
}

export function FilmArticleReview(props) {
  const {p, busy, act, error} = props;
  if (p.status === 'paused' || p.status === 'stopped') {
    return <section className="wb-working-workspace">
      <div className="wb-working-card">
        <h2>{p.error ? '未能提取原文' : '已暂停提取原文'}</h2>
        <p>{p.text}</p>
        {(error || p.error) && <p className="inline-error" role="alert">{error || p.error}</p>}
        <p>可以重试，也可以在新项目的“有文章或笔记”中直接粘贴正文。</p>
        <button className="primary" disabled={busy} onClick={() => act('resume')}>
          {p.mode === 'auto' ? '重新提取并自动制作' : '重新提取'}
        </button>
      </div>
    </section>;
  }
  return <section className="wb-workspace wb-script-workspace" id="task-review" aria-label="提取原文与生成口播稿">
    <div className="wb-three-col wb-script-grid is-preparing">
      <ArticleSource {...props}/>
      <aside className="wb-pane wb-pane-right wb-script-inspector"><ScriptSettings {...props}/></aside>
    </div>
  </section>;
}

function stamp(seconds) {
  const t = Math.floor(seconds);
  return [Math.floor(t / 60), t % 60].map(n => String(n).padStart(2, '0')).join(':');
}

function timecode(seconds) {
  const tenths = Math.round(seconds * 10);
  return stamp(tenths / 10) + '.' + tenths % 10;
}

function VoicePlayer({ref, id, sample, duration, speed, savedSpeed, onSpeed, enhanced, onEnhanced, busy, onPosition}) {
  const audio = useRef(null);
  const stopAt = useRef(null);
  const resume = useRef(null);
  const [loading, setLoading] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [volume, setVolume] = useState(1);
  const [position, setPosition] = useState(0);
  const [failure, setFailure] = useState('');
  const output = duration / speed;
  const difference = Math.round(duration) - Math.round(output);

  useEffect(() => {
    const player = audio.current;
    player.preservesPitch = true;
    player.defaultPlaybackRate = player.playbackRate = speed;
  }, [speed, enhanced]);

  // Both segment bounds and seeking use the source clock, even when changing
  // speed mid-sentence. A timeupdate event alone can be a quarter-second late.
  useEffect(() => {
    if (!playing) return;
    const player = audio.current;
    let timer;
    function checkEnd() {
      if (stopAt.current == null || player.paused) return;
      const remaining = stopAt.current - player.currentTime;
      if (remaining <= 0) {
        const end = stopAt.current;
        player.pause();
        player.currentTime = end;
        setPosition(end);
      } else {
        timer = setTimeout(checkEnd, Math.min(80, remaining * 1000 / speed));
      }
    }
    function checkEndAfterSeek() {
      clearTimeout(timer);
      checkEnd();
    }
    player.addEventListener('seeked', checkEndAfterSeek);
    checkEnd();
    return () => {
      clearTimeout(timer);
      player.removeEventListener('seeked', checkEndAfterSeek);
    };
  }, [playing, speed, enhanced]);

  function switchVoice(next) {
    if (next === enhanced) return;
    const player = audio.current;
    resume.current = {time: loading || failure ? position : player.currentTime,
      play: !player.paused, end: stopAt.current};
    player.pause();
    setPlaying(false);
    setFailure('');
    setLoading(true);
    onEnhanced(next);
  }

  function play(end = null) {
    stopAt.current = end;
    setFailure('');
    audio.current.play().catch(e => {
      if (e.name !== 'AbortError') setFailure('录音暂时无法播放，请检查录音文件。');
    });
  }
  React.useImperativeHandle(ref, () => ({
    play(start, end) {
      resume.current = null;
      audio.current.currentTime = start;
      setPosition(start);
      play(end);
    },
    pause() { resume.current = null; audio.current.pause(); },
  }));

  return <div className="wb-audio-card film-audio">
    <Pick label="口播速度" value={speed} options={voiceSpeeds(savedSpeed)} disabled={busy} onChange={onSpeed}/>
    <VoiceChoice enhanced={enhanced} disabled={busy} onChange={switchVoice}/>
    <dl className="film-durations" aria-live="polite">
      <div><dt>原始时长</dt><dd>{stamp(Math.round(duration))}</dd></div>
      <div><dt>{sample ? '试听时长' : '成片时长'}</dt><dd>{stamp(Math.round(output))}</dd></div>
      <div><dt>{difference < 0 ? '延长' : '缩短'}时长</dt><dd>{stamp(Math.abs(difference))}</dd></div>
    </dl>
    <audio key={String(enhanced)} ref={audio}
      src={'/api/films/' + id + '/review.wav?version=' + (enhanced ? 'enhanced' : 'original') + (sample ? '&sample=1' : '')} preload="metadata"
      onLoadedMetadata={e => {
        const player = e.currentTarget;
        player.volume = volume;
        setLoading(false);
        const pending = resume.current;
        resume.current = null;
        if (pending) {
          player.currentTime = pending.time;
          if (pending.play) play(pending.end);
        }
      }}
      onTimeUpdate={e => {
        const t = e.currentTarget.currentTime;
        setPosition(t);
        if (stopAt.current == null && !e.currentTarget.paused) onPosition(t);
      }}
      onPlay={() => setPlaying(true)}
      onPause={e => {
        if (!e.currentTarget.paused) return;
        setPlaying(false);
        stopAt.current = null;
      }}
      onError={() => {
        setLoading(false);
        setFailure(enhanced ? '人声增强失败，请切回原声或重试。' : '加载原声失败，仍可校对文案。');
      }}/>
    {loading && <small className="wb-muted-copy" role="status">{enhanced ? '正在本机增强人声…' : '正在加载原声…'}</small>}
    <div className="film-playback">
      <button className="icon-button" disabled={loading} aria-label={playing ? '暂停试听' : '播放录音'}
        onClick={() => playing ? audio.current.pause() : play()}>
        <Icon name={playing ? 'pause' : 'play'} size={16}/>
      </button>
      <input type="range" aria-label="试听进度" disabled={loading} min={0} max={output} step="0.01"
        value={position / speed} aria-valuetext={timecode(position / speed)}
        onChange={e => {
          stopAt.current = null;
          const t = Number(e.target.value) * speed;
          audio.current.currentTime = t;
          setPosition(t);
          onPosition(t);
        }}/>
      <span>{stamp(Math.round(position / speed))} / {stamp(Math.round(output))}</span>
      <Popover trigger="click" content={<input type="range" aria-label="试听音量" min="0" max="1" step="0.01"
        value={volume} onChange={e => {
          audio.current.volume = Number(e.target.value);
          setVolume(audio.current.volume);
        }}/>}>
        <button className="icon-button" aria-label="调整试听音量">
          <Icon name={volume ? 'volume' : 'muted'} size={16}/>
        </button>
      </Popover>
    </div>
    {failure && <p className="inline-error" role="alert">{failure}</p>}
  </div>;
}

const Line = memo(function Line({index, text, offset, speed, selected, changed, matched, busy, onChange, onPlay, onReset, onSelect}) {
  return <li className="wb-transcript-row" data-current={selected} data-match={matched} data-changed={changed}>
    <span className="wb-transcript-index">{index + 1}</span>
    {offset != null && <button className="wb-transcript-play" onClick={() => onPlay(index)}
      title={'试听本句 · 原始时间 ' + timecode(offset)} aria-label={'播放第 ' + (index + 1) + ' 段录音'}>{timecode(offset / speed)}</button>}
    <div className="film-copy" data-text={text + ' '}>
      <textarea className="wb-transcript-text" aria-label={'第 ' + (index + 1) + ' 段文案'} rows={1}
        value={text} disabled={busy} onFocus={() => onSelect(index)}
        aria-invalid={!text.trim()} onChange={e => onChange(index, e.target.value)}
        onKeyDown={e => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
          e.preventDefault();
          const row = e.currentTarget.closest('li');
          (e.shiftKey ? row.previousElementSibling : row.nextElementSibling)?.querySelector('textarea')?.focus();
        }}/>
      {changed && <button className="text-button" disabled={busy} aria-label={'还原第 ' + (index + 1) + ' 段'}
        title="还原本句" onClick={() => onReset(index)}><Icon name="undo" size={14}/></button>}
    </div>
  </li>;
});

export function FilmScriptReview({p, busy, error, act, onVoiceSettings}) {
  const recorded = !!p.timedVoice;
  const synth = !!p.speechModel;
  const article = !recorded && ['article', 'url'].includes(p.kind);
  const initial = React.useMemo(() => p.script.map(row => row.text), [p.script]);
  const draftKey = 'video-factory.film-script.' + p.id;
  const [draft] = useState(() => {
    try {
      const draft = JSON.parse(sessionStorage.getItem(draftKey));
      if (draft?.lines?.length !== initial.length) return null;
      if (draft.generation === p.generation) return draft;
      // Keep only actual edits when replacing an older local transcript with model text.
      if (p.priorTranscript?.generations.includes(draft.generation)) {
        return {...draft, lines: draft.lines.map((text, i) => text === p.priorTranscript.lines[i] ? initial[i] : text)};
      }
    } catch {}
    return null;
  });
  const canChooseEngine = !p.shots?.length && !p.boardProgress;
  const savedEngine = p.spec?.renderEngine || 'default';
  const [engineEdit, setEngine] = useState(draft?.renderEngine ?? null);
  const renderEngine = engineEdit ?? savedEngine;
  const enginePicker = canChooseEngine && <RenderEnginePicker value={renderEngine} disabled={busy}
    available={p.fframesAvailable} rustAvailable={p.rustAvailable} local={p.model === false}
    adapter={p.engine === 'javascript'} onChange={value => {setEngine(value); setSaved(false);}}/>;
  const [edits, setLines] = useState(draft?.lines ?? null);
  const [speedEdit, setSpeed] = useState(draft?.speed ?? null);
  const speed = speedEdit ?? p.speed;
  const speedChanged = (recorded || synth) && speed !== p.speed;
  const [toneEdit, setTone] = useState(draft?.tone ?? null);
  const savedTone = p.voiceConfig?.voice || 'longanyang';
  const tone = toneEdit ?? savedTone;
  const toneChanged = synth && tone !== savedTone;
  const [voiceEdit, setVoiceEdit] = useState(draft?.voiceEnhanced ?? null);
  const voiceEnhanced = voiceEdit ?? !!p.tracks.voiceEnhanced;
  const voiceChanged = toneChanged || (recorded || synth) && voiceEnhanced !== !!p.tracks.voiceEnhanced;
  const lines = edits || initial;
  const [readingEdit, setReadings] = useState(draft?.pronunciations ?? null);
  const pronunciations = readingEdit ?? p.pronunciations;
  const readingChanged = line => synth && spokenLine(line, pronunciations) !== spokenLine(line, p.pronunciations);
  const readingsChanged = synth && lines.some(readingChanged);
  const [query, setQuery] = useState('');
  const [hit, setHit] = useState(0);
  const [current, setCurrent] = useState(0);
  const [saved, setSaved] = useState(false);
  const audio = useRef(null);
  const body = useRef(null);
  const end = p.script.at(-1);
  const duration = recorded ? (p.voiceDuration ?? end.offset + end.duration * p.speed) : 0;
  const changed = lines.flatMap((line, i) => line !== initial[i] ? [i] : []);
  const sample = synth && p.speechSample && !toneChanged && lines[0] === initial[0] && !readingChanged(lines[0]);
  const full = sample && p.speechFull && !changed.length && !readingsChanged && p.speechReady?.every(Boolean);
  const offsets = React.useMemo(() => {
    if (recorded) return p.script.map(row => row.offset);
    if (!full) return [];
    let seconds = 0;
    return p.script.map(row => {
      const start = seconds;
      seconds += row.duration * p.speed;
      return start;
    });
  }, [p.script, p.speed, recorded, full]);
  const speechLength = full ? offsets.at(-1) + end.duration * p.speed : p.script[0].duration * p.speed;
  const playbackDuration = recorded ? duration : speechLength;
  const dirty = changed.length > 0 || speedChanged || voiceChanged || readingsChanged || renderEngine !== savedEngine;
  const empty = lines.findIndex(line => !line.trim());
  const target = empty >= 0 ? empty : changed.find(i => i > current) ?? changed[0];
  const term = query.trim().toLowerCase();
  const matches = term ? lines.flatMap((line, i) => line.toLowerCase().includes(term) ? [i] : []) : [];
  const selected = matches.length ? matches[hit % matches.length] : null;
  function reveal(index) {
    const row = body.current?.children[index];
    if (!row) return;
    const box = row.getBoundingClientRect();
    const viewport = body.current.getBoundingClientRect();
    if (box.top < viewport.top || box.bottom > viewport.bottom) body.current.scrollTop += box.top - viewport.top - viewport.height / 3;
  }
  function focusLine(index) {
    audio.current?.pause();
    reveal(index);
    const row = body.current.children[index];
    row.querySelector('textarea').focus({preventScroll: true});
    row.scrollIntoView({block: 'nearest'});
  }
  useEffect(() => { if (selected != null) { setCurrent(selected); reveal(selected); } }, [selected]);
  useEffect(() => {
    try {
      if (dirty) sessionStorage.setItem(draftKey, JSON.stringify({generation: p.generation, lines, speed, voiceEnhanced, tone, pronunciations, renderEngine}));
      else sessionStorage.removeItem(draftKey);
    } catch {}
    if (!dirty) return;
    const warn = event => {event.preventDefault(); event.returnValue = '';};
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, lines, speed, voiceEnhanced, tone, pronunciations, renderEngine, draftKey, p.generation]);
  const change = React.useCallback((i, value) => {
    setLines(old => (old || initial).map((line, j) => j === i ? value : line));
    setSaved(false);
  }, [initial]);
  const reset = React.useCallback(i => change(i, initial[i]), [initial, change]);
  // The proofreader keys saved corrections by source timestamps, never preview times.
  const segments = recorded ? p.script.map((row, i) => ({
    text: lines[i], start: Math.round(row.offset * 1000),
    end: Math.round((p.script[i + 1]?.offset ?? duration) * 1000),
  })) : [];
  function position(time) {
    const i = Math.max(0, offsets.findLastIndex(offset => offset <= time));
    if (i !== current && !query && document.activeElement?.tagName !== 'TEXTAREA') {
      setCurrent(i);
      reveal(i);
    }
  }
  const play = React.useCallback(i => {
    audio.current?.play(offsets[i], offsets[i + 1] ?? playbackDuration);
    setCurrent(i);
  }, [offsets, playbackDuration]);
  async function submit(saveOnly, values = lines, action) {
    const blank = values.findIndex(line => !line.trim());
    if (blank >= 0) {
      focusLine(blank);
      return false;
    }
    audio.current?.pause();
    if (!await act(action || (saveOnly ? 'save_script' : 'script'), {
      ...(synth ? {voice: tone, pronunciations} : {}),
      ...(canChooseEngine ? {renderEngine} : {}),
      lines: values, ...(speedChanged ? {speed} : {}), ...(voiceChanged ? {voiceEnhanced} : {}),
    })) return false;
    try { sessionStorage.removeItem(draftKey); } catch {}
    setEngine(null);
    setLines(null);
    setSpeed(null);
    setVoiceEdit(null);
    setTone(null);
    setReadings(null);
    setSaved(saveOnly);
    return true;
  }
  function next(step) {
    if (matches.length) setHit((hit + step + matches.length) % matches.length);
  }
  const controls = {busy, speed, savedSpeed: p.speed, enhanced: voiceEnhanced,
    onSpeed: value => {setSpeed(value); setSaved(false);},
    onEnhanced: value => {setVoiceEdit(value); setSaved(false);}};
  const proof = {
    segments, locked: busy, play, pause: () => audio.current?.pause(),
    formatTime: ms => '成片 ' + timecode(ms / 1000 / speed),
    onSave: rows => submit(true, rows.map(row => row.text)),
  };
  const source = p.srt ? '导入字幕' : p.transcriptionSource === 'model' ? 'AI 听写' : '本地转写';
  const status = empty >= 0 ? '第 ' + (empty + 1) + ' 段为空' : changed.length + ' 段未保存';
  const groups = Array.from({length: Math.ceil(lines.length / 20)}, (_, n) => n * 20);
  return <section className="wb-workspace wb-voice-workspace film-review" id="task-review" aria-label="校对文案">
    <div className={'wb-three-col ' + (article ? 'wb-script-grid' : 'wb-voice-grid')}>
      {article ? <ArticleSource {...{p, busy, act}}/> : <aside className="wb-pane wb-pane-left">
        <header className="wb-pane-header"><h2 className="wb-pane-title">段落导航</h2>
          <span className="wb-transcript-count">{lines.length} 段</span></header>
        <div className="wb-rail-list">
          {groups.map(i => <button key={i} className={'wb-rail-item' + (current >= i && current < i + 20 ? ' is-selected' : '')}
            onClick={() => {
              setQuery('');
              setCurrent(i);
              body.current.scrollTop += body.current.children[i].getBoundingClientRect().top - body.current.getBoundingClientRect().top;
            }}>
            <span className="wb-rail-item-top">
              <span className="wb-shot-num">{i + 1} – {Math.min(i + 20, lines.length)}</span>
              {recorded && <span className="wb-rail-tc wb-mono">{timecode(p.script[i].offset / speed)}</span>}
            </span>
            <span className="wb-rail-title">{lines[i]}</span>
          </button>)}
        </div>
      </aside>}
      <div className="wb-pane wb-pane-center wb-voice-script-pane wb-transcript-pane">
        <header className="wb-pane-header">
          <h2 className="wb-pane-title">{article ? '核对口播稿' : recorded ? '核对口播文字' : '核对文案'}</h2>
          {target != null ? <button type="button" className={'wb-align-pill ' + (empty >= 0 ? 'is-error' : 'is-dirty')}
            disabled={busy} title={'定位到第 ' + (target + 1) + ' 段'} onClick={() => focusLine(target)}>
            {status}<span>{empty < 0 && changed.length > 1 ? '下一处' : '定位'}</span>
          </button> : <span className={'wb-align-pill ' + (dirty ? 'is-dirty' : saved ? 'is-ok' : '')}
            role="status">{readingsChanged ? '读音未保存' : voiceChanged ? '声音设置未保存' : speedChanged ? '语速未保存' : renderEngine !== savedEngine ? '渲染引擎未保存' : saved ? '草稿已保存' : '待确认文案'}</span>}
        </header>
        {error && <p className="inline-error" role="alert">{error}</p>}
        <div className="wb-transcript-review" data-recorded={!!offsets.length}>
          <div className="film-search">
            <label className="wb-field"><input aria-label="查找文案" type="search" placeholder="查找文案" value={query}
              onChange={e => {setHit(0); setQuery(e.target.value);}}
              onKeyDown={e => {if (e.key === 'Enter' && !e.nativeEvent.isComposing) next(e.shiftKey ? -1 : 1);}}/></label>
            {term && <>
              <span className="wb-transcript-count">{matches.length ? hit % matches.length + 1 : 0}/{matches.length}</span>
              <button className="text-button" disabled={!matches.length} onClick={() => next(-1)}>上一处</button>
              <button className="text-button" disabled={!matches.length} onClick={() => next(1)}>下一处</button>
            </>}
          </div>
          <div className="wb-transcript-columns" aria-hidden="true"><span>序号</span>{!!offsets.length && <span>成片时间</span>}<span>{recorded ? source : '正文'}（可编辑）</span></div>
          <ol className="wb-transcript-list" ref={body}>
            {lines.map((text, i) => <Line key={i} index={i} text={text} speed={speed} offset={offsets[i]}
              selected={current === i} matched={selected === i} changed={text !== initial[i]} onSelect={setCurrent}
              busy={busy} onPlay={play} onChange={change} onReset={reset}/>)}
          </ol>
        </div>
      </div>
      {synth || article ? <aside className="wb-pane wb-pane-right wb-script-inspector film-speech">
        {synth && <>
          <header className="wb-pane-header">
            <h2 className="wb-pane-title">口播配音</h2>
            <span className="wb-muted">{full ? '完整配音' : sample ? '首句试听' : '待试听'}</span>
          </header>
          <ModelSettingsLink label="语音模型设置" model={p.speechModel} onClick={onVoiceSettings}/>
          <VoicePicker model={p.speechModel} voice={tone} disabled={busy}
            onChange={value => {setTone(value); setSaved(false);}}/>
          <FilmReadings {...{p, lines, busy}} rules={pronunciations} onOpen={() => audio.current?.pause()}
            apply={rules => {setReadings(rules); setSaved(false);}}/>
          {sample && !p.speechJob ? <VoicePlayer key={full ? p.speechFull : p.speechSample}
            ref={audio} id={p.id} sample={!full} duration={speechLength} {...controls} onPosition={position}/> : <>
            <Pick label="口播速度" value={speed} options={voiceSpeeds(p.speed)} disabled={busy} onChange={controls.onSpeed}/>
            <VoiceChoice enhanced={voiceEnhanced} disabled={busy} onChange={controls.onEnhanced}/>
          </>}
          <p className="wb-muted-copy" role="status">{p.speechJob === 'full'
            ? '正在合成完整配音 · ' + (p.linesDone ?? 0) + ' / ' + lines.length + ' 句'
            : full ? '点击成片时间可试听单句。调速和增强均在本机完成。'
            : sample ? '完整配音会复用已合成的句子，按当前语速对齐分镜。'
            : '点击下方“生成试听”合成首句。百炼按合成内容计费，调速和增强在本机完成。'}</p>
          {p.speechJob === 'full' && <button className="secondary" onClick={() => act('pause')}>停止合成并保留已完成的配音</button>}
        </>}
        {enginePicker}
        {article && <details className="film-rewrite"><summary>重新生成口播稿</summary>
          <ScriptSettings {...{p, busy, act, dirty}}/></details>}
      </aside> : <aside className="wb-pane wb-pane-right wb-voice-audio-pane">
        <header className="wb-pane-header"><h2 className="wb-pane-title">{recorded ? '试听录音' : '文案信息'}</h2></header>
        {enginePicker}
        {recorded && <VoicePlayer ref={audio} id={p.id} duration={duration} {...controls} onPosition={position}/>}
        <div className="wb-pane-header"><span className="wb-pane-title">当前段落</span>
          <span className="wb-transcript-count">第 {current + 1} 段</span></div>
        <div className="wb-script-readonly">{lines[current] || '请补全本段文字'}</div>
        {recorded && <>
          <p className="wb-muted-copy">点击成片时间试听本句。确认后，字幕和分镜将按所选语速生成。</p>
          <TranscriptCorrection {...proof} storageKey={'film.' + p.id}/>
        </>}
        <p className="wb-muted-copy">按 Enter 编辑下一段，按 Shift + Enter 返回上一段。</p>
      </aside>}
    </div>
    <footer className="wb-bottom-bar">
      <div className="wb-bottom-meta"><span>{p.name}</span><span>{lines.join('').length} 字</span></div>
      <div className="wb-bottom-actions">
        <button className="secondary" disabled={busy || !dirty} onClick={() => submit(true)}>保存草稿</button>
        {synth && !full ? <button className="primary" disabled={busy || empty >= 0}
          onClick={e => {
            if (window.matchMedia('(max-width: 1080px)').matches) {
              e.currentTarget.closest('section').querySelector('.film-speech').scrollIntoView({block: 'nearest'});
            }
            submit(true, lines, sample ? 'full_speech' : 'preview_speech');
          }}>
          {p.speechJob ? '正在生成…' : sample ? '生成完整配音' : '生成试听'}
        </button> : <button className="primary" disabled={busy} onClick={() => submit(false)}>确认并生成分镜</button>}
      </div>
    </footer>
  </section>;
}
