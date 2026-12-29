import React, {useEffect, useRef, useState} from 'react';
import {Modal, Select} from 'antd';
import {Player} from '@remotion/player';
import {Film} from '../video/film';
import {request, uploadFile} from './api';
import {Icon, ModelSettingsLink} from './ui';
import {VisualChoice} from './video-styles';
import {ShotDirection, StyleReview} from './shot-direction';

const seconds = frames => Number((frames / 30).toFixed(3));
const roles = {music: '音乐', voice: '人声', effect: '音效'};
const types = [['music', '声音'], ['visual', '画面'], ['assistant', 'AI 编辑'], ['captions', '字幕']];
const position = (clip, frames) => ({left: clip.start / frames * 100 + '%', width: (clip.end - clip.start) / frames * 100 + '%'});
const uid = () => crypto.randomUUID();

function Timeline({comp, assets, selected, select, setShot, playhead, seek}) {
  const {frames} = comp.canvas;
  const shots = comp.shots.length ? comp.shots : [{start: 0, end: frames, brief: '原片'}];
  return <div className="mix-tracks">
    <div className="mix-row"><small>秒</small><div className="mix-ruler">
      {Array.from({length: 6}, (_, i) => <span key={i}>{seconds(Math.round(i*frames/5))}</span>)}
      <input type="range" aria-label="播放位置" min={0} max={frames-1} value={playhead}
        onChange={e => seek(Number(e.target.value))}/>
    </div></div>
    <div className="mix-row"><small>画面</small><div className="mix-lane">
      {shots.map((shot, i) => <button key={i} style={position(shot,frames)} title={shot.brief}
        onClick={() => {seek(shot.start); setShot(i);}}>{comp.shots.length ? i+1+' · ' : ''}{shot.brief}</button>)}
    </div></div>
    {comp.clips.map(c => <div key={c.id} className="mix-row"><small>{roles[c.role]}</small>
      <div className="mix-lane" data-role={c.role}>
        <button style={position(c,frames)} title={assets[c.asset].name} aria-pressed={selected === c.id}
          onClick={() => select(c.id)}>{c.muted ? '静音 · ' : ''}{assets[c.asset].name}　{c.gainDb} dB</button>
      </div></div>)}
    {!comp.clips.length && <div className="mix-row"><small>声音</small><span className="wb-muted">尚未添加声音，可直接导出无声视频。</span></div>}
    <div className="mix-needle" style={{left: 'calc(48px + (100% - 48px) * '+playhead/frames+')'}}/>
  </div>;
}

function ClipForm({clip, assets, save, remove, beat, disabled, file, frames, setDirty}) {
  const [value, setValue] = useState(clip);
  const change = patch => setValue(prev => ({...prev, ...patch}));
  const changed = JSON.stringify(value) !== JSON.stringify(clip);
  useEffect(() => {setDirty(changed); return () => setDirty(false);}, [changed, setDirty]);
  const asset = assets[value.asset];
  const times = [['start','入场'],['end','结束'],['sourceIn','素材起点'],['fadeIn','淡入'],['fadeOut','淡出']];
  return <fieldset disabled={disabled} className="mix-group">
    <div className="vf-line"><b>{roles[clip.role]}片段</b>
      <button className="text-button" onClick={remove}><Icon name="trash" size={14}/> 移除片段</button></div>
    <Select value={value.asset} disabled={disabled} aria-label="替换音源" onChange={asset => change({asset, sourceIn:0})}
      options={Object.entries(assets).map(([value,a]) => ({value,label:a.name}))}/>
    <audio controls preload="none" src={file(value.asset)} aria-label="试听源文件"/>
    <small>源文件 · {seconds(asset.frames)} 秒</small>
    <label className="mix-volume">音量 <input type="range" min="-60" max="12" step=".5"
      value={value.gainDb} onChange={e => change({gainDb:Number(e.target.value)})}/><output>{value.gainDb} dB</output></label>
    <div className="mix-times">{times.map(([key,label]) => <label key={key}>{label}（秒）
      <input type="number" key={key === 'sourceIn' ? value.asset : key} defaultValue={seconds(value[key])} min="0" max={seconds(key === 'sourceIn' ? asset.frames : frames)}
        step="0.1" onChange={e => change({[key]:Math.round(Number(e.target.value)*30)})}/>
    </label>)}</div>
    <div className="vf-line">
      <label><input type="checkbox" checked={value.loop} onChange={e => change({loop:e.target.checked})}/> 循环</label>
      <label><input type="checkbox" checked={value.muted} onChange={e => change({muted:e.target.checked})}/> 静音</label>
    </div>
    {!value.loop && value.end-value.start > asset.frames-value.sourceIn && <small>素材结束后保留静音。</small>}
    <button className="primary" disabled={!changed} onClick={() => {
      const {id, role, ...patch} = value;
      save(patch);
    }}>{changed ? '保存片段修改' : '片段已保存'}</button>
    {beat && <button className="secondary" disabled={changed} onClick={beat}>按这首歌的重拍建议切点</button>}
  </fieldset>;
}

function Captions({comp, edit}) {
  const [lines, setLines] = useState(comp.cues);
  return <div className="mix-group"><b>外置字幕</b>
    <p className="wb-muted">字幕随新版本导出为 SRT。已经压进原片的字幕会保留在画面中。</p>
    {lines.map((line,i) => <div key={i} className="mix-group">
      <div className="vf-line">{['start','end'].map(k => <label key={k}>{k === 'start' ? '开始' : '结束'}秒
        <input type="number" min={0} step=".1" value={seconds(line[k])}
          onChange={e => setLines(lines.map((l,j) => i === j ? {...l,[k]:Math.round(Number(e.target.value)*30)} : l))}/></label>)}
        <button className="text-button" onClick={() => setLines(lines.filter((_,j) => j!==i))}>移除</button></div>
      <textarea aria-label={'字幕'+(i+1)} value={line.text} maxLength={180}
        onChange={e => setLines(lines.map((l,j) => i === j ? {...l,text:e.target.value} : l))}/>
    </div>)}
    <button className="secondary" disabled={lines.at(-1)?.end >= comp.canvas.frames} onClick={() => {
      const start = lines.at(-1)?.end || 0;
      setLines([...lines,{text:'',start,end:Math.min(comp.canvas.frames,start+90)}]);
    }}>添加字幕</button>
    <button className="primary" onClick={() => edit([{op:'caption',cues:lines}])}>保存字幕</button>
  </div>;
}

function Assistant({run, onSettings, disabled, job, storyboardModel}) {
  const {shots, movie} = job.composition;
  const prompt = !movie && job.composition.prompt;
  const dialogue = [...(job.composition.dialogue || []), ...(job.questions || [])];
  const direct = !!shots.length;
  const messages = useRef(null);
  useEffect(() => {
    if (messages.current) messages.current.scrollTop = messages.current.scrollHeight;
  }, [dialogue.length, job.run?.id]);
  const [text,setText] = useState('');
  return <div className="mix-group">
    {prompt && <div className="vf-conversation" role="log" ref={messages}>
      <p>{prompt}</p>
      {direct && <p>已生成 {shots.length} 个镜头。可以告诉我想怎么改。</p>}
      {dialogue.map((turn,i) => <React.Fragment key={i}>
        <p>{turn.request}</p><p>{turn.revision && 'v'+turn.revision+' · '}{turn.summary}</p>
      </React.Fragment>)}
      {job.run?.target === 'revise' && job.run.revision === job.revision && !['review','completed'].includes(job.status) && <p>{job.run.input.instruction}</p>}
    </div>}
    {prompt && !direct && <p className="wb-muted">生成后可以直接描述修改要求，AI 会保留原版。</p>}
    {(!prompt || direct) && <>
    <b>{direct ? '继续修改动画' : '告诉 AI 要修改什么'}</b>
    <textarea aria-label="编辑要求" placeholder={prompt ? '例如，第二镜用箭头表现空气流动，再把背景音乐调低一点。' : '例如，最后 10 秒让第二段音乐逐渐淡入。'} rows={4}
      value={text} maxLength={2000} onChange={e => setText(e.target.value)}/>
    <p className="wb-muted">{prompt ? 'AI 将修改画面、节奏或已有音轨并导出新版。可以撤销，已导出的版本会保留。' :
      'AI 根据文字和音轨信息生成建议，应用前可核对操作。'}</p>
    <button className="primary" disabled={disabled || !text.trim() || (prompt && !direct)} onClick={async () => {
      const sent = text;
      if (await run(direct ? 'revise' : 'plan', {instruction:sent})) setText(value => value === sent ? '' : value);
    }}>{prompt ? '发送并生成新版' : '生成修改建议'}</button></>}
    <ModelSettingsLink label="分镜模型" model={storyboardModel} onClick={() => onSettings('storyboard')}/>
  </div>;
}

function VoiceOver({run, disabled, voiceModel, onSettings}) {
  const [text,setText] = useState('');
  const [catalog,setCatalog] = useState([]);
  const [preferredVoice,setVoice] = useState('');
  useEffect(() => { request('/api/voice-catalog').then(data => {
    setCatalog(data.voices);
  }).catch(() => {}); }, []);
  const availableVoices = catalog.filter(item => item.model === voiceModel);
  const voice = availableVoices.find(item => item.id === preferredVoice)?.id || availableVoices[0]?.id;
  return <details>
    <summary>添加 AI 旁白</summary>
    <ModelSettingsLink label="配音模型" model={voiceModel} onClick={() => onSettings('voice')}/>
    <textarea aria-label="旁白文稿" placeholder="输入要朗读的旁白" rows={4}
      value={text} maxLength={2000} onChange={e => setText(e.target.value)}/>
    <Select value={voice || undefined} disabled={disabled} aria-label="旁白音色" onChange={setVoice}
      options={availableVoices.map(v => ({value:v.id,label:v.label}))}/>
    <button className="secondary" disabled={!voice || !text.trim() || disabled}
      onClick={() => run('voice',{instruction:text, voice})}>生成并添加旁白</button>
    <small>旁白由已配置的配音服务生成，按服务商规则计费。</small>
  </details>;
}

export default function CompositionEditor({job, onChange, onSettings, styleOptions, storyboardModel, voiceModel}) {
  const comp = job.composition;
  const {clips, shots, canvas} = comp;
  const {frames} = canvas;
  const [panel,setPanel] = useState(comp.prompt && !comp.movie ? 'assistant' : 'music');
  const [selected,setSelected] = useState(null);
  const [selectedShot,setShot] = useState(0);
  const shot = Math.min(selectedShot, Math.max(0, shots.length-1));
  const [instruction,setInstruction] = useState('');
  const [asset,setAsset] = useState('');
  const [role,setRole] = useState('music');
  const [musicPrompt,setMusicPrompt] = useState('');
  const [playhead,setPlayhead] = useState(0);
  const [pending,setPending] = useState(false);
  const [modal, contextHolder] = Modal.useModal();
  const [dirty,setDirty] = useState(false);
  const [error,setError] = useState('');
  const picker = useRef(null);
  const video = useRef(null);
  const player = useRef(null);
  const base = '/api/projects/'+job.id;
  const file = name => base+'/files/'+name;
  const running = ['queued','running'].includes(job.status);
  const busy = pending || running;
  const editingLocked = pending || (running && !['preview','export','mix'].includes(job.run?.target));
  const clip = clips.find(c => c.id === selected) || clips.at(-1);
  const aid = job.assets[asset] ? asset : Object.keys(job.assets).at(-1);
  const published = job.exports.findLast(e => e.revision === job.revision);
  const playable = job.preview || published?.file || job.exports.findLast(e => e.revision === job.restoredFrom)?.file;
  useEffect(() => {setPlayhead(0);}, [playable, frames]);
  const source = playable || comp.movie || (job.baseReady ? 'picture.mp4' : null);
  const needsArt = comp.prompt && !shots.length && !comp.movie;
  const canRender = !needsArt && !!frames && !dirty && comp.styleReview?.status !== 'blocked';
  useEffect(() => {
    const handle = player.current;
    if (!handle) return;
    const update = e => setPlayhead(e.detail.frame);
    handle.addEventListener('frameupdate', update);
    return () => handle.removeEventListener('frameupdate', update);
  }, [source, shots.length]);
  function seek(frame) {
    setPlayhead(frame);
    if (video.current) video.current.currentTime = frame / 30;
    player.current?.seekTo(frame);
  }
  async function submit(action) {
    if (pending) return;
    setError(''); setPending(true);
    try {
      const next = await action();
      onChange(next);
      return next;
    } catch (e) {setError(e.message);}
    finally {setPending(false);}
  }
  const post = (path, data) => request(base+'/'+path, {...data, requestId:uid(), baseRevision:job.revision});
  const run = (target, fields={}) => submit(() => post('runs',{target,...fields}));
  const edit = operations => submit(() => post('edits',{operations}));
  function add(id, start=0) {
    const end = role === 'music' ? frames : Math.min(frames,start+job.assets[id].frames);
    const ops = [{op:'clip.add',clip:{asset:id, role, start, end, fadeOut:role==='music' ? Math.min(24,end-start) : 0}}];
    edit(ops).then(next => {if (next) setSelected(next.composition.clips.at(-1).id);});
  }
  function importAudio(audio) {
    submit(async () => {
      const result = audio ? await uploadFile(base+'/assets',audio) : await request(base+'/assets',{builtin:true});
      setAsset(result.id);
      return result.project;
    });
  }
  async function switchPanel(id, target) {
    if (dirty) {
      const discard = await modal.confirm({
        title: '放弃片段修改？',
        content: '切换后，当前片段未保存的修改将丢失。',
        okText: '放弃修改',
        okButtonProps: {danger: true},
        cancelText: '继续编辑',
      });
      if (!discard) return;
    }
    setPanel(id);
    if (id === 'music') setSelected(target);
    if (id === 'visual') setShot(target || 0);
  }
  const action = edit => edit.op === 'clip.update' ? '修改片段' : edit.op === 'clip.add' ? '插入片段' :
    edit.op === 'clip.remove' ? '移除片段' : edit.op === 'duck' ? '调整人声避让' : '调整切点';
  return <section className="wb-workspace mix-studio" aria-label="视频编辑">
    {contextHolder}
    <div className="mix-toolbar">
      <div className="vf-line"><strong>{job.sourceType==='idea'?'Vibe Motion':'视频配乐'}</strong>
        <small>{comp.direction?.name && comp.direction.name+' · '}v{job.revision}{frames ? '　'+seconds(frames)+' 秒' : ''}</small>
        <button className="text-button" disabled={busy || dirty || !comp.parent || (comp.prompt && comp.parent === 1)} onClick={() =>
          submit(() => post('edits',{restore:comp.parent, undo:true}))}>撤销</button></div>
      <div className="vf-line">
        {job.sourceType === 'idea' && !needsArt && <VisualChoice {...styleOptions} saved={comp.direction}
          disabled={busy || dirty} actionError={error} regenerateNote="用新风格生成并导出一版。可以从已导出版本下载或恢复之前的作品。"
          onRegenerate={choice => run('generate', {...choice, autoExport:true})}/>}
        <button className="secondary" disabled={!canRender || busy} onClick={() => run('preview')}><Icon name="play" size={15}/>合成预览</button>
        <button className="primary" disabled={!canRender || busy} onClick={() => run('export')}>导出新版本</button>
      </div>
    </div>
    {dirty && <div className="mix-banner" role="status">请先保存片段修改，再预览或导出。</div>}
    {running && <div className="mix-banner" role="status">v{job.run.revision} · {job.progressText || '制作中…'}
      <button className="text-button" disabled={pending} onClick={() => submit(() => post('cancel',{runId:job.run.id}))}>取消任务</button></div>}
    {(error || job.error || job.notice) && <div className="mix-banner" role="alert">
      {error || job.error || job.notice}
      {job.error && job.run?.revision === job.revision && <button className="secondary" disabled={busy} onClick={() => run('retry')}>重试上次操作</button>}
    </div>}
    <div className="mix-layout">
      <div className="mix-main">
        <div className="mix-screen">
          {source ? <video controls ref={video} src={file(source)} onTimeUpdate={e =>
            setPlayhead(Math.max(0, Math.min(frames-1,Math.round(e.currentTarget.currentTime*30))))}/> :
            shots.length ? <Player component={Film} ref={player} controls compositionWidth={canvas.width}
              compositionHeight={canvas.height} fps={30} durationInFrames={frames}
              inputProps={{assetBase: file(''), project:{...canvas,assets:comp.artAssets,scenes:shots,captions:[],palette:{bg:comp.background},referenceRender:comp.referenceRender}}}
              style={{width:'100%',height:'100%'}}/> :
            <div className="mix-empty"><Icon name={needsArt?'palette':'camera'} size={30}/>
              <h2>{busy ? job.progressText || '正在制作' : needsArt ? '创作要求' : '正在准备画面'}</h2>
              <p>{comp.prompt || job.sourceTitle}</p>
              {needsArt && <>
                <span>{seconds(frames)} 秒 · {canvas.width} × {canvas.height} · 无口播</span>
                {!busy && <>
                <button className="secondary" disabled={busy} onClick={() => run('generate',{autoExport:true})}>生成动画</button>
                <small>全片使用程序化矢量绘图和参数化动画。</small></>}
                <ModelSettingsLink label="分镜模型" model={storyboardModel} onClick={() => onSettings('storyboard')}/>
              </>}
            </div>}
        </div>
        <div className="vf-line mix-caption"><small>{playable ? '当前版本 · 已合成' : needsArt ? '生成后将自动合成画面和声音' : '画面预览 · 合成预览后可听到完整混音'}</small>
          <small className="wb-mono">{seconds(playhead)} / {seconds(frames || 0)} s</small></div>
        {frames > 0 && <Timeline comp={comp} assets={job.assets} selected={clip?.id} select={id => switchPanel('music',id)}
          setShot={i => switchPanel('visual',i)} playhead={playhead} seek={seek}/>}
        {job.exports.length > 0 && <div className="mix-versions"><b>已导出版本</b>
          {job.exports.slice().reverse().map((item,i) => <div className="vf-line" key={item.file}>
            <span>第 {job.exports.length-i} 版 · v{item.revision}</span>
            <a className="text-button" href={file(item.file)+'?download=1'}>下载 MP4</a>
            {item.subtitles && <a className="text-button" href={file(item.subtitles)+'?download=1'}>下载 SRT</a>}
            {item.revision !== job.revision && <button className="text-button" disabled={busy}
              onClick={() => submit(() => post('edits',{restore:item.revision}))}>恢复为新草稿</button>}
          </div>)}
        </div>}
      </div>
      <aside className="mix-inspector">
        <StyleReview review={comp.styleReview} onSelect={index => {
          if (!shots[index] || dirty) return;
          switchPanel('visual',index);
          seek(shots[index].start);
        }}/>
        <div className="vf-tabs">{types.map(([id,label]) => <button key={id} aria-pressed={panel === id}
          onClick={() => panel !== id && switchPanel(id)}>{label}</button>)}</div>
        {job.proposal && <div className="mix-proposal">
          <b>修改建议</b><p>{job.proposal.summary}</p>
          {job.proposal.operations?.map((op,i) => <small key={i}>{action(op)} {job.assets[(op.clip || op.set)?.asset]?.name ||
            job.assets[clips.find(c=>c.id===op.id)?.asset]?.name}　{(op.set || op.clip)?.gainDb != null && (op.set || op.clip).gainDb+' dB'}</small>)}
          <button className="primary" disabled={busy} onClick={() => job.proposal.redraw ?
            run('redraw',job.proposal.redraw) : edit(job.proposal.operations)}>
            {job.proposal.redraw ? '确认重绘（调用模型）' : '应用建议'}</button>
        </div>}
        <fieldset className="mix-group" disabled={editingLocked || !frames}>
          {panel === 'music' && <>
            <b>声音素材</b>
            <VoiceOver run={run} disabled={busy || dirty} {...{voiceModel, onSettings}}/>
            {job.generators.music && <details><summary>生成配乐</summary>
              <textarea placeholder="描述音乐的风格、节奏与情绪" value={musicPrompt} maxLength={2000}
                onChange={e => setMusicPrompt(e.target.value)}/>
              <button className="secondary" disabled={!musicPrompt.trim()} onClick={() =>
                run('generate_music',{instruction:musicPrompt})}>调用外部音乐服务（费用待核实）</button>
            </details>}
            <div className="vf-line">
              <button className="secondary" onClick={() => picker.current.click()}>导入音频</button>
              <button className="secondary" onClick={() => {
                const existing = Object.keys(job.assets).find(k => job.assets[k].builtin);
                if (existing) setAsset(existing); else importAudio(null);
              }}>内置配乐</button>
              <input type="file" ref={picker} hidden aria-label="选择音频" accept=".wav,.mp3,.m4a,.aac,.flac,.ogg,.aiff"
                onChange={e => {if (e.target.files[0]) importAudio(e.target.files[0]);e.target.value='';}}/>
            </div>
            {aid ? <>
              <Select className="mix-asset-picker" value={aid} disabled={editingLocked} aria-label="选择素材" onChange={setAsset}
                options={Object.entries(job.assets).map(([value,a]) => ({value,label:a.name}))}/>
              <audio src={file(aid)} aria-label="试听素材" controls preload="none"/>
              <div className="vf-line">
                <Select aria-label="声音用途" value={role} disabled={editingLocked} onChange={setRole}
                  options={Object.entries(roles).map(([value,label]) => ({value,label}))}/>
                <button className="primary" disabled={dirty} onClick={() => add(aid)}>添加到时间线</button>
                <button className="text-button" disabled={dirty} onClick={() => add(aid,playhead)}>从播放头插入</button>
              </div>
            </> : <small>导入自己的音乐或选择内置配乐。发布前请确认使用权限。</small>}
            <label><input type="checkbox" disabled={dirty} checked={comp.duck} onChange={e => edit([{op:'duck',value:e.target.checked}])}/> 有人声时压低音乐</label>
            {clips.some(c => !c.muted) && (job.master
              ? <><b>完整混音</b><audio controls preload="metadata" aria-label="完整混音" src={file(job.master)}/></>
              : <button className="secondary" disabled={busy || dirty} onClick={() => run('mix')}>只试听混音</button>)}
            {clip && <ClipForm key={job.revision+clip.id} clip={clip} setDirty={setDirty} assets={job.assets} file={file} frames={frames}
              save={patch => edit([{op:'clip.update',id:clip.id,set:patch}])}
              remove={() => edit([{op:'clip.remove',id:clip.id}])} disabled={editingLocked}
              beat={shots.length>1 && clip.role==='music' ? () => run('beats',{clipId:clip.id}) : null}/>}
          </>}
          {panel === 'visual' && <>
            <b>{shots.length ? '编辑分镜' : '画面信息'}</b>
            <p>{canvas.width} × {canvas.height} · 30 fps</p>
            {shots.length ? <>
              <Select aria-label="选择镜头" value={shot} disabled={editingLocked} onChange={i => {setShot(i); seek(shots[i].start);}}
                options={shots.map((s,i) => ({value:i,label:`第 ${i+1} 镜 · ${seconds(s.start)}–${seconds(s.end)} 秒`}))}/>
              <p>{shots[shot].brief}</p>
              <ShotDirection scene={shots[shot]}/>
              <textarea aria-label="重绘要求" placeholder="只重绘这一镜，保留其余镜头" maxLength={1000} value={instruction}
                onChange={e => setInstruction(e.target.value)}/>
              <button className="primary" disabled={!instruction.trim()} onClick={() => run('redraw',{index:shot,instruction,autoExport:true})}>调用模型重绘本镜</button>
            </> : <p>{needsArt ? '先生成动画，再按镜头编辑。' : '保留原片画面，编辑声音不会重做分镜。'}</p>}
          </>}
          {panel === 'assistant' && <Assistant job={job} run={run} onSettings={onSettings}
            storyboardModel={storyboardModel} disabled={busy || dirty}/>}
          {panel === 'captions' && <Captions comp={comp} key={job.revision} edit={edit}/>}
        </fieldset>
      </aside>
    </div>
  </section>;
}
