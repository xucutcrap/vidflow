import React, {useRef, useState} from 'react';
import catalog from '../style-catalog.json';

export const initialStyle = {styleId: catalog.defaultStyleId};
const groups = [
  ['all', '全部'], ['material', '材料画法'], ['period', '时代风格'], ['research', '研究配方'],
];
const groupLabel = Object.fromEntries(groups);
const byId = Object.fromEntries(catalog.styles.map(style => [style.id, style]));

function Preview({style, lazy = false}) {
  return <img className="style-preview" src={`/style-previews/${style.id}.webp`} alt={`${style.name}参考静帧`}
    width="480" height="270" loading={lazy ? 'lazy' : 'eager'} decoding="async"/>;
}

function StyleNote({style}) {
  return <dl className="style-note">
    <div><dt>画法</dt><dd>{style.technique}</dd></div>
    <div><dt>动效</dt><dd>{style.motion}</dd></div>
  </dl>;
}

export function StylePicker({value, onChange, onReading, disabled}) {
  const library = useRef(null);
  const [category, setCategory] = useState('all');
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [previewId, setPreviewId] = useState(null);
  const selected = byId[value.styleId];
  const preview = byId[previewId] ?? selected;
  const query = search.trim().toLowerCase();
  const matches = catalog.styles.filter(style => (category === 'all' || style.category === category) &&
    (!query || [style.name, style.id, style.technique].some(text => text.toLowerCase().includes(query))));

  async function upload(event) {
    const input = event.target;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    setError('');
    if (!/\.md$/i.test(file.name) || !file.size || file.size > 32768 || file.name.length > 120) {
      setError('请选择不超过 32 KiB 的 Markdown（.md）文件。');
      return;
    }
    onReading(true);
    try {
      const content = new TextDecoder('utf-8', {fatal: true}).decode(await file.arrayBuffer());
      if (!content.trim() || content.includes('\0')) throw new Error();
      onChange({...value, custom: {filename: file.name, content}});
    } catch {
      setError('无法读取风格 Skill，请检查文件是否为 UTF-8 的 Markdown。');
    } finally {
      onReading(false);
    }
  }

  function openLibrary() {
    setPreviewId(selected.id);
    setCategory('all');
    setSearch('');
    library.current.showModal();
  }

  return <details className="style-picker" open>
    <summary>
      <div className="style-mark" aria-hidden="true"><i/><i/><i/></div>
      <span className="style-summary">
        <span className="style-kicker">画面风格</span>
        <strong>{value.custom?.filename ?? selected.name}</strong>
      </span>
      <span className="style-chevron" aria-hidden="true"/>
    </summary>
    <div className="style-body">
      <fieldset disabled={disabled}>
        <legend className="sr-only">选择画面风格</legend>
        {value.custom ? <div className="uploaded-skill">
          <span>已上传 {value.custom.filename}</span>
          <button type="button" className="text-button" onClick={() => onChange({styleId: value.styleId})}>移除</button>
        </div> : <><Preview style={selected}/><StyleNote style={selected}/></>}
        <div className="style-tools">
          <button type="button" className="secondary" onClick={openLibrary}>浏览风格</button>
          <label className="secondary style-upload-button">
            <input type="file" accept=".md,text/markdown" aria-label="上传风格 Skill" onChange={upload}/>
            {value.custom ? '更换 Skill' : '上传 Skill'}
          </label>
        </div>
        {error && <div className="style-error" role="alert">{error}</div>}
      </fieldset>
      <dialog className="style-gallery" ref={library} aria-labelledby="style-gallery-title"
        onClose={() => setPreviewId(null)}>
        {previewId !== null && <>
          <header className="gallery-heading">
            <div><h2 id="style-gallery-title">风格库</h2><p>{catalog.skill.label} · {catalog.styles.length} 个风格</p></div>
            <button type="button" className="secondary" onClick={() => library.current.close()}>关闭</button>
          </header>
          <div className="gallery-layout">
            <section className="gallery-catalog" aria-label="内置风格">
              <label className="style-search"><span className="sr-only">搜索内置风格</span>
                <input autoFocus type="search" placeholder="搜索内置风格" value={search} onChange={event => setSearch(event.target.value)}/>
              </label>
              <div className="style-filters" aria-label="风格分类">
                {groups.map(([id, label]) => <button key={id} type="button" aria-pressed={category === id}
                  onClick={() => setCategory(id)}>{label}</button>)}
              </div>
              <ul className="gallery-grid">
                {matches.map(style => <li key={style.id}>
                  <button type="button" onClick={() => setPreviewId(style.id)} aria-pressed={preview.id === style.id}>
                    <Preview style={style} lazy/>
                    <span>{style.name}</span>
                  </button>
                </li>)}
              </ul>
              {!matches.length && <div className="style-empty" role="status">没有找到匹配的风格。</div>}
            </section>
            <section className="gallery-inspector" aria-label="所选风格">
              <Preview style={preview}/>
              <div className="gallery-caption">
                <span>{groupLabel[preview.category]} · {preview.category === 'research' ? '研究试作' : '参考静帧'}</span>
                <h3>{preview.name}</h3>
              </div>
              <StyleNote style={preview}/>
              <button type="button" className="primary" disabled={disabled} onClick={() => {
                onChange({styleId: preview.id});
                library.current.close();
              }}>使用此风格</button>
            </section>
          </div>
        </>}
      </dialog>
    </div>
  </details>;
}
