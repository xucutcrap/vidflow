import React, {useRef, useState} from 'react';
import {Alert, Button, Empty, Input, Modal, Segmented, Spin} from 'antd';
import {ArtworkOption} from './artwork';
import catalog from '../video-style-library.json';
import {Icon} from './ui';
import {missingReference, referenceSelection} from './reference-evidence.mjs';

const libraries = Object.fromEntries(catalog.libraries.map(library => [library.id, library]));
export const videoPresets = Object.fromEntries(catalog.presets.map(preset => [preset.id, preset]));

export function StyleStill({preset, eager = false}) {
  return <img className="video-style-still" src={`/video-style-stills/${preset.id}.webp`}
    alt={`${preset.name}的 VidFlow 静帧示例`} width="864" height="540"
    loading={eager ? 'eager' : 'lazy'} decoding="async"/>;
}

function SourceLink({href, children}) {
  if (!href) return null;
  return <a href={href} target="_blank" rel="noreferrer">{children}<Icon name="external" size={13}/></a>;
}

export function VideoStyleLibrary({selectedId, onUse, busy}) {
  const [libraryId, setLibraryId] = useState('');
  const [search, setSearch] = useState('');
  const [preview, setPreview] = useState(null);
  const dialog = useRef(null);
  const gridHeading = useRef(null);
  const query = search.trim().toLowerCase();
  const matches = catalog.presets.filter(preset => {
    const library = libraries[preset.library];
    return (!libraryId || preset.library === libraryId) &&
      (!query || [preset.name, preset.look, preset.rhythm, library.name, library.id, library.category]
        .some(text => text.toLowerCase().includes(query)));
  });
  const library = preview && libraries[preview.library];

  function open(preset) {
    setPreview(preset);
    dialog.current.showModal();
  }

  function filter(id, jump = false) {
    setLibraryId(id);
    if (jump) {
      setSearch('');
      gridHeading.current.focus({preventScroll: true});
      gridHeading.current.scrollIntoView({block: 'start'});
    }
  }

  return <section className="wb-workspace wb-page video-style-workspace" aria-labelledby="video-style-title">
    <div className="video-style-shell">
      <header className="video-style-hero">
        <div className="video-style-hero-copy">
          <p className="video-style-hero-meta">{catalog.libraries.length} 个风格来源 <span/> {catalog.presets.length} 款静帧配方</p>
          <h1 id="video-style-title">视频风格库</h1>
          <p>先看画面，再为你的视频选定构图、材质和节奏。</p>
          <button type="button" className="primary video-style-hero-button" onClick={() => filter('', true)}>
            浏览全部风格 <Icon name="arrowDown" size={16}/>
          </button>
        </div>
        <div className="video-style-hero-art" aria-label="推荐风格">
          <button type="button" className="video-style-hero-cover" onClick={() => open(videoPresets['anidoodle-paper'])}>
            <StyleStill preset={videoPresets['anidoodle-paper']} eager/>
            <span>剪纸分层</span>
          </button>
          <button type="button" className="video-style-hero-detail" onClick={() => open(videoPresets['vibe-orbit'])}>
            <StyleStill preset={videoPresets['vibe-orbit']} eager/>
            <span>球面路径</span>
          </button>
          <button type="button" className="video-style-hero-detail" onClick={() => open(videoPresets['lemo-oil-painting'])}>
            <StyleStill preset={videoPresets['lemo-oil-painting']} eager/>
            <span>厚涂油画</span>
          </button>
        </div>
      </header>

      <section className="video-style-catalog" aria-labelledby="video-style-catalog-title">
        <div className="video-style-toolbar">
          <h2 id="video-style-catalog-title" tabIndex={-1} ref={gridHeading}>
            {libraries[libraryId]?.category ?? '全部风格'} <span aria-live="polite">{matches.length}</span>
          </h2>
          <Input className="vf-catalog-search" prefix={<Icon name="search" size={16}/>} allowClear
          aria-label="搜索风格配方" placeholder="搜索风格或原库"
          value={search} onChange={event => setSearch(event.target.value)}/>
        </div>
        <div className="video-style-filters" role="group" aria-label="原库筛选">
          <button type="button" aria-pressed={!libraryId} onClick={() => filter('')}>全部</button>
          {catalog.libraries.map(item => <button type="button" key={item.id}
            title={item.name} aria-pressed={item.id === libraryId} onClick={() => filter(item.id)}>
            {item.category}
          </button>)}
        </div>

        {matches.length ? <ul className="video-style-grid">
          {matches.map((preset, index) => <li key={preset.id}>
            <button type="button" className="video-style-card" onClick={() => open(preset)}
              aria-label={`查看${preset.name}`} aria-haspopup="dialog" data-selected={selectedId === preset.id}>
              <div className="video-style-card-image">
                <StyleStill preset={preset} eager={index < 4}/>
                {selectedId === preset.id && <span className="video-style-selected">已选</span>}
              </div>
              <div className="video-style-card-info">
                <div><strong>{preset.name}</strong><span>{libraries[preset.library].name}</span></div>
              </div>
            </button>
          </li>)}
        </ul> : <div className="video-style-empty">
          <Icon name="search" size={25}/>
          <p role="status">没有找到匹配的配方。</p>
          <button type="button" className="secondary" onClick={() => {setSearch(''); filter('');}}>清除筛选</button>
        </div>}
      </section>

      <footer className="video-style-sources">
        <SourceLink href={catalog.videoUrl}>Avery 推荐视频</SourceLink>
        <SourceLink href={catalog.atlasUrl}>Avery 原始目录</SourceLink>
      </footer>
    </div>

    <dialog ref={dialog} className="video-style-dialog" aria-labelledby="video-style-detail-title"
      onClose={() => setPreview(null)} onClick={event => {if (event.target === dialog.current) dialog.current.close();}}>
      {preview && <article className="video-style-dialog-body">
        <header>
          <div><p>{library.category} / {library.name}</p><h2 id="video-style-detail-title">{preview.name}</h2></div>
          <button type="button" className="video-style-close" aria-label="关闭风格详情" autoFocus
            onClick={() => dialog.current.close()}><Icon name="close" size={20}/></button>
        </header>
        <div className="video-style-dialog-frame"><StyleStill preset={preview} eager/></div>
        <div className="video-style-dialog-caption"><span>VidFlow 配方示意静帧</span>
          <SourceLink href={preview.example}>原库样片</SourceLink></div>
        <dl className="video-style-notes">
          <div><dt>画面</dt><dd>{preview.look}</dd></div>
          <div><dt>节奏</dt><dd>{preview.rhythm}</dd></div>
        </dl>
        <p className="video-style-library-note">{library.description}</p>
        <footer>
          <SourceLink href={library.url}>浏览完整原库</SourceLink>
          <button type="button" className="primary" disabled={busy} onClick={() => {
            dialog.current.close();
            onUse(preview.id);
          }}>使用此风格</button>
        </footer>
      </article>}
    </dialog>
  </section>;
}

// Only visible references need a video decoder, even in a large library.
function ReferenceStill({profile}) {
  const frame = useRef(null);
  const [visible, setVisible] = useState(false);
  const [failed, setFailed] = useState('');
  const url = profile?.videoUrl;
  React.useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, []);
  return <span ref={frame} className="vf-reference-still" aria-hidden="true">
    {!url || failed === url ? <small>无预览</small> : visible &&
      <video muted playsInline preload="metadata" src={url + '#t=0.001'} onError={() => setFailed(url)}/>}
  </span>;
}

function StyleBrowser({active, selectedId, profiles, profilesLoading, profileError, retryProfiles, disabled, apply}) {
  const resultsRef = useRef(null);
  const [references, setReferences] = useState(Boolean(selectedId));
  React.useLayoutEffect(() => {
    const list = resultsRef.current;
    const current = list.querySelector('[aria-pressed=true]');
    if (current) list.scrollTop = current.getBoundingClientRect().top - list.getBoundingClientRect().top - 8;
  }, [references, profiles.length]);
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const matches = (...fields) => !query || fields.some(text => text?.toLowerCase().includes(query));
  const results = references ? profiles.filter(p => matches(p.name, p.author, p.sourceTitle, p.tagline)) :
    catalog.presets.filter(p => matches(p.name, libraries[p.library].name, libraries[p.library].category, p.look));

  const loading = references && profilesLoading;
  const failed = references && profileError;
  const sourceLabel = (name, count) => <>{name}<span aria-hidden="true" className="vf-source-count">{count}</span></>;
  return <>
    <header className="vf-browser-toolbar">
      <Segmented aria-label="风格来源" value={references ? 'references' : 'presets'}
        onChange={key => {setSearch(''); setReferences(key === 'references');}}
        options={[
          {value:'presets', label:sourceLabel('内置风格', catalog.presets.length)},
          {value:'references', label:sourceLabel('我的参考片', profiles.length)},
        ]}/>
      <Input prefix={<Icon name="search" size={16}/>} allowClear value={search}
        onPressEnter={event => event.preventDefault()}
        aria-label={references ? '搜索参考片' : '搜索内置风格'}
        placeholder={references ? '搜索名称、作者或视频标题' : '搜索风格或系列'}
        onChange={event => setSearch(event.target.value)}/>
    </header>
    <div ref={resultsRef} className="vf-browser-results" key={references + ':' + query}>
      {failed && <Alert type="error" showIcon title="参考片加载失败"
        action={<Button size="small" onClick={retryProfiles}>重新加载</Button>}/>}
      {results.length ? (references ? <div className="vf-reference-grid">
        {results.map(profile => {
          const caption = [profile.author, profile.sourceTitle || profile.tagline].filter(Boolean).join(' · ');
          return <button type="button" key={profile.id} className="vf-reference-card" disabled={disabled}
            aria-label={'参考片 · ' + profile.name} aria-pressed={profile.id === selectedId}
            title={[profile.name, caption].filter(Boolean).join('\n')} onClick={() => apply(referenceSelection(profile.id, profile))}>
            <ReferenceStill profile={profile}/>
            <span className="vf-reference-copy">
              <strong>{profile.name}</strong>
              {profile.author && <small>{profile.author}</small>}
              {(profile.sourceTitle || profile.tagline) && <small>{profile.sourceTitle || profile.tagline}</small>}
            </span>
          </button>;
        })}
      </div> : <div className="vf-looks">
        {results.map(item => <PresetChoice key={item.id} {...{item, active, disabled}} choose={apply}/>)}
      </div>) : !failed && <div className="vf-browser-empty" role="status">
        {loading ? <Spin/> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={query ? '没有匹配的' + (references ? '参考片' : '风格') : '暂无可用参考片，请先在参考片库完成视频拆解。'}>
          {query && <Button onClick={() => setSearch('')}>清空搜索</Button>}
        </Empty>}
      </div>}
    </div>
  </>;
}

function PresetChoice({item, active, disabled, choose}) {
  return <button type="button" className="vf-look" aria-pressed={item.id === active?.id}
    aria-label={item.name} title={item.look} disabled={disabled} onClick={() => choose({stylePresetId:item.id})}>
    <StyleStill preset={item}/><strong>{item.name}</strong>
    <small>{libraries[item.library].name}</small>
  </button>;
}

// A tiny print for the unbound state. Only user selections show a library still.
function CreativeMark() {
  return <svg viewBox="0 0 120 76" aria-hidden="true" className="vf-creative-mark">
    <rect width="120" height="76" fill="#f2dfbb"/>
    <circle cx="82" cy="27" r="17" fill="#dc673d"/>
    <path fill="#e8ad54" d="M0 18Q17 14 36 31T73 46Q95 25 120 31V76H0Z"/>
    <path fill="#8eaba0" d="M0 38C25 9 52 60 76 43Q104 20 120 25V76H0Z"/>
    <path fill="#356765" d="M0 29C23 24 41 69 78 50Q105 34 120 37V76H0Z"/>
    <path fill="#193e43" d="M0 56C33 30 62 89 120 43V76H0Z"/>
    <g stroke="#fff2cf" strokeWidth=".8" fill="none">
      {Array.from({length: 6}, (_, i) => <path key={i} transform={`translate(0 ${i * 3})`}
        d="M-3 33C32 17 49 88 124 36"/>)}
    </g>
    <path d="M24 15q4-1 6 2 1-4 6-5M41 21q3-1 5 1 1-3 4-4" stroke="#324f49" strokeWidth="1.4" fill="none"/>
  </svg>;
}

export function VisualChoice({value: selection = {}, onChange, disabled, saved: snapshot, profiles = [],
  onRegenerate, regenerateNote, actionError, allowArtwork, ...loadingProps}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(null);
  const [submitted, setSubmitted] = useState(false);
  const value = onRegenerate ? draft || {} : selection;
  const saved = value.autoStyle || snapshot?.automatic ? null : snapshot;
  const choices = profiles.filter(p => p.usable);
  const preset = videoPresets[value.stylePresetId];
  const selectedId = value.referenceId || (!preset && saved?.kind !== 'preset' ? saved?.id : undefined);
  const reference = !missingReference(value, choices) && choices.find(p => p.id === selectedId);
  const active = preset || (!value.referenceId && saved?.kind === 'preset' && videoPresets[saved.id]);
  const label = preset?.name || (value.referenceId ? reference?.name ||
    (loadingProps.profilesLoading ? '正在加载参考片…' : '参考片不可用，请重选') : saved?.name || '跟随创意');
  const detail = active ? active.look : selectedId ? reference?.sourceTitle || saved?.sourceTitle || '沿用参考片的画法与节奏'
    : 'AI 根据内容自由设计画面与动效';
  function apply(choice) {
    if (onRegenerate) {
      setDraft(choice);
      setSubmitted(false);
    } else {
      setOpen(false);
      onChange(choice);
    }
  }
  function close() {
    setOpen(false);
    setDraft(null);
    setSubmitted(false);
  }
  return <>
    {onRegenerate ? <button className="secondary" type="button" disabled={disabled} aria-haspopup="dialog"
      onClick={() => setOpen(true)}>修改风格</button> : <div className="vf-style-choice">
      <div className="vf-style-line">
        <div className="vf-current" aria-live="polite">
          <div className="vf-style-art">
            {active ? <StyleStill preset={active}/> : selectedId ? <ReferenceStill profile={reference}/> : <CreativeMark/>}
          </div>
          <div className="vf-style-copy">
            <div className="vf-style-name">
              <strong title={label}>{label}</strong>
              {active && <span className="vf-inks" aria-hidden="true">
                {active.palette.map((color,i) => <i key={i} style={{backgroundColor:color}}/>)}
              </span>}
            </div>
            <small title={detail}>{detail}</small>
          </div>
        </div>
        <button className="vf-style-trigger" type="button" disabled={disabled} aria-haspopup="dialog"
          onClick={() => setOpen(true)}>选择风格与参考片</button>
      </div>
      {value.referenceId && !reference && !loadingProps.profilesLoading &&
        <div className="inline-error" role="alert">
          已保留所选参考片（{value.referenceId}{value.referenceRevision && ' · 版本 ' + value.referenceRevision.slice(0, 10)}）。
          请重新加载或重新选择可用版本。
          {loadingProps.retryProfiles && <button type="button" className="text-button"
            disabled={disabled} onClick={() => loadingProps.retryProfiles()}>重新加载</button>}
        </div>}
    </div>}
    <Modal className="vf-style-dialog" title={onRegenerate ? '修改画面风格' : '选择画面风格'}
      width={960} centered open={open} destroyOnHidden onCancel={() => {if (!onRegenerate || !disabled) close();}}
      footer={<>
        {onRegenerate && <div className="vf-style-regenerate-note">
          <p>{regenerateNote}</p>
          {allowArtwork && (draft?.referenceId || preset?.examples) &&
            <ArtworkOption key={draft.referenceId || preset.id} disabled={disabled} value={draft.artwork}
              change={artwork => setDraft({...draft, artwork})}/>}
          {submitted && actionError && <p className="inline-error" role="alert">{actionError}</p>}
        </div>}
        <footer className="vf-style-footer">
          <span>当前选择</span><strong title={label}>{label}</strong>
          {(active || selectedId || saved) && <Button disabled={disabled}
            onClick={() => apply(onRegenerate || saved ? {autoStyle:true} : {})}>恢复跟随创意</Button>}
          {onRegenerate && <Button type="primary" disabled={disabled || !draft || (!!draft.referenceId && !reference)}
            onClick={async () => {
              setSubmitted(true);
              if (await onRegenerate(draft)) close();
            }}>按新风格重做</Button>}
        </footer>
      </>}>
      <StyleBrowser {...{active, selectedId, disabled, apply}} {...loadingProps} profiles={choices}/>
    </Modal>
  </>;
}

export function ProjectRestyle({job, styleOptions, disabled, onAction, actionError}) {
  return <VisualChoice {...styleOptions} saved={job.referenceProfile} {...{disabled, actionError}}
    regenerateNote="按新风格重新生成分镜，并重新审核关键镜头。已确认的口播和声音可继续使用。"
    onRegenerate={choice => onAction('change_style', choice)}/>;
}
