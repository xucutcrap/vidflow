import React from 'react';
import {Button, Checkbox, Input, InputNumber, Select} from 'antd';
import {ArtworkOption} from './artwork';
import {Icon} from './ui';
import {VisualChoice, videoPresets} from './video-styles';
import {missingReference} from './reference-evidence.mjs';

const entries = [
  ['idea', '只有一个想法', 'palette', '用一句话描述想法，生成无旁白动画。'],
  ['article', '有文章或笔记', 'library', '粘贴文章正文、文字笔记或公开文章链接，先生成一版口播稿。'],
  ['script', '有现成讲稿', 'rewrite', '粘贴准备念出来的讲稿，再选择配音方式。'],
  ['audio', '有口播录音', 'waveform', '上传随手录的音频，核对识别文字后配上画面。'],
  ['video', '有出镜视频', 'camera', '保留真人讲解画面，加上动画和图解。'],
];

// Only change an option when its corresponding instruction changes. A manual
// choice remains in effect while the user edits other parts of the idea.
function promptOptions(text) {
  const duration = text.match(/(?:^|[^.\d第])(\d+)\s*秒/);
  const ratio = /横屏|16[:：]9/.test(text) ? '16:9' : /方形|1[:：]1(?!\d)/.test(text) ? '1:1' :
    /竖屏|9[:：]16/.test(text) ? '9:16' : undefined;
  const music = /(?:不要|去掉|不加|无需|无|关闭|取消|不需要)\s*(?:BGM|配乐|背景音乐|音乐)|静音|无声/i.test(text) ? false :
    /BGM|配乐|背景音乐/i.test(text) ? true : undefined;
  return {ratio, music, seconds:duration ? Number(duration[1]) : undefined};
}

export function NewProjectWorkspace(props) {
  const {entry, setEntry, idea, setIdea, movie, setMovie, audio, setAudio, sourceType, setSourceType, sourceText, setSourceText,
    url, setUrl, onSubmit, busy, error, clearError, onOpenSettings, scriptBrief, setScriptBrief} = props;
  const {ratio, setRatio, seconds, setSeconds, music, setMusic, visual, setVisual, styleOptions} = props;
  const [artwork, setArtwork] = React.useState(null);
  const [external, setExternal] = React.useState(false);
  const useExternal = !!props.provider?.generators?.video && external;
  const limits = props.provider?.recordingLimits;
  const audioFormats = limits?.audioFormats || ['.mp3', '.wav', '.m4a', '.aac', '.flac'];
  const [drag, setDrag] = React.useState(false);
  const picker = React.useRef(null);
  const isIdea = entry === 'idea', video = entry === 'video', audioEntry = entry === 'audio', article = entry === 'article';
  const text = entry === 'script' || sourceType === 'text';
  const count = Array.from(sourceText).length;
  const wrongMovie = video && movie && !/\.(mp4|mov)$/i.test(movie.name);
  const movieError = wrongMovie ? '请选择带原声的竖屏 MP4 或 MOV。' :
    video && movie && (!movie.size || movie.size > limits?.bytes) ? '视频为空或超过文件大小上限。' : '';
  const audioError = audioEntry && audio && (!audioFormats.includes(audio.name.slice(audio.name.lastIndexOf('.')).toLowerCase())
    ? '请选择 MP3、WAV、M4A、AAC 或 FLAC 音频。'
    : !audio.size || audio.size > limits?.bytes ? '音频为空或超过文件大小上限。' : '');
  const invalidStyle = missingReference(isIdea ? visual : props.sourceVisual, styleOptions.profiles);
  const chosenStyle = props.sourceVisual?.referenceId
    ? styleOptions.profiles?.find(p => p.id === props.sourceVisual.referenceId)
    : videoPresets[props.sourceVisual?.stylePresetId];
  const chosenReference = invalidStyle
    ? <VisualChoice {...styleOptions} value={props.sourceVisual} onChange={props.setSourceVisual} disabled={busy}/>
    : chosenStyle && <div className="vf-line wb-muted-copy">
      <span>分镜画风 · {chosenStyle.name}</span>
      <button className="text-button" type="button" disabled={busy} onClick={() => {
        props.setSourceVisual({});
        clearError();
      }}>取消选择</button>
    </div>;
  const disabled = busy || !!movieError || !!audioError || !!invalidStyle ||
    (isIdea ? !idea.trim() || !Number.isInteger(seconds) || seconds < 2 || seconds > 180 :
      video ? !movie : audioEntry ? !audio : !(text ? sourceText : url).trim() || (text && count > 120000));
  function submit(event) {
    event.preventDefault();
    if (needsModel) {
      onOpenSettings();
      return;
    }
    if (!disabled) onSubmit(isIdea ? {prompt: idea, seconds, music, ratio, ...visual, ...(!useExternal && artwork ? {artwork} : {}), external:useExternal, autoProduce:true} : {});
  }
  function choose(file) {
    if (file) {
      if (audioEntry) setAudio(file);
      else setMovie(file);
      clearError();
    }
  }
  const needsModel = isIdea && !useExternal && props.provider && (!props.provider.hasApiKey || !props.provider.visibleModels?.length);
  const action = needsModel ? '先配置生成模型' : isIdea ? '生成动画' : audioEntry ? '上传并识别录音'
    : video ? '导入视频并识别口播' : article ? '准备口播稿' : '使用这份讲稿';
  const [preview, setPreview] = React.useState('');
  const [previewRatio, setPreviewRatio] = React.useState(9 / 16);
  React.useEffect(() => {
    setPreviewRatio(9 / 16);
    if (!movie || movieError || !video) {setPreview(''); return;}
    const local = URL.createObjectURL(movie);
    setPreview(local);
    return () => URL.revokeObjectURL(local);
  }, [movie, video, movieError]);
  return <section className="wb-workspace wb-page wb-new-workspace" aria-labelledby="new-project-title">
    <form className="source-form vf-entry" onSubmit={submit}>
      <h1 id="new-project-title">你手头有什么？</h1>
      <div className="vf-entry-choices" role="group" aria-label="创作起点">
        {entries.map(([id, name, icon, description]) => <button type="button" key={id} disabled={busy}
          aria-pressed={id === entry} aria-labelledby={`vf-entry-${id}`} aria-describedby={`vf-entry-${id}-description`}
          onClick={() => {setEntry(id); clearError();}}>
          <Icon name={icon}/>
          <span id={`vf-entry-${id}`}>{name}</span>
          <small id={`vf-entry-${id}-description`}>{description}</small>
        </button>)}
      </div>
      {isIdea || video || audioEntry ? <div className="vf-start">
        {isIdea ? <>
          <h2>想做一段什么动画？</h2>
          <Input.TextArea disabled={busy} aria-label="创作要求" value={idea} maxLength={3000} onChange={e => {
            const value = e.target.value;
            const before = promptOptions(idea), next = promptOptions(value);
            setIdea(value);
            if (next.seconds !== before.seconds && next.seconds >= 2 && next.seconds <= 180) setSeconds(next.seconds);
            if (next.ratio && next.ratio !== before.ratio) setRatio(next.ratio);
            if (next.music !== undefined && next.music !== before.music) setMusic(next.music);
          }} placeholder="描述你想做的动画。例如，用深蓝色背景演示月相变化，展示阳光照亮月球的过程。"/>
          <VisualChoice {...styleOptions} value={visual} onChange={choice => {setVisual(choice); setArtwork(null);}} disabled={busy}/>
          {!useExternal && (visual.referenceId || videoPresets[visual.stylePresetId]?.examples) &&
            <ArtworkOption value={artwork} change={setArtwork} disabled={busy} openSettings={props.openImageSettings}/>}
          <div className="vf-line vf-options">
            <label>画幅 <Select aria-label="画幅" disabled={busy} value={ratio} onChange={setRatio}
              options={[{value:'9:16',label:'竖屏 9:16'}, {value:'16:9',label:'横屏 16:9'}, {value:'1:1',label:'方形 1:1'}]}/></label>
            <label>时长 <InputNumber disabled={busy} aria-label="动画时长" min={2} max={180} precision={0}
              value={seconds} onChange={setSeconds} suffix="秒"/></label>
            <Checkbox disabled={busy} checked={music} onChange={e => setMusic(e.target.checked)}>加入内置配乐</Checkbox>
            {props.provider?.generators?.video && <label>生成方式 <Select aria-label="生成方式" value={useExternal ? 'external':'animation'}
              onChange={id => setExternal(id === 'external')} disabled={busy}
              options={[{value:'animation',label:'可编辑动画'}, {value:'external',label:'外部视频服务'}]}/></label>}
            <Button type="link" onClick={onOpenSettings}>模型设置</Button>
          </div>
        </> : audioEntry ? <>
          <h2>用口播音频制作视频</h2>
          <p>上传录好的音频，工作台会在本机识别文字。核对后可按讲述节奏生成画面和字幕。</p>
          <button type="button" className="vf-drop" data-over={drag} onClick={() => picker.current.click()} disabled={busy}
            onDragOver={e => {e.preventDefault(); setDrag(true);}} onDragLeave={() => setDrag(false)}
            onDrop={e => {e.preventDefault(); setDrag(false); choose(e.dataTransfer.files[0]);}}>
            <Icon name="waveform" size={32}/><strong>{audio?.name || '选择音频或拖到这里'}</strong>
            <span>{audio ? '点击更换文件' : 'MP3、WAV、M4A、AAC 或 FLAC'}</span>
          </button>
          <input ref={picker} aria-label="选择本地口播音频" hidden type="file" accept={audioFormats.join(',')}
            onChange={e => choose(e.target.files?.[0])}/>
          {limits && <p>最大 {Math.round(limits.bytes / 1024**2)} MiB</p>}
        </> : <>
          <h2>给真人口播添加动画和图解</h2>
          <p>AI 根据你的讲述安排动画和图解。</p>
          {preview ? <div className="vf-video-card">
            <div className="vf-video-stage">
              <video controls className="vf-file-preview" src={preview} preload="metadata" aria-label="口播视频预览"
                style={{aspectRatio: previewRatio, width: `min(100%, ${Math.round(380 * previewRatio)}px)`}}
                onLoadedMetadata={e => {const el = e.currentTarget; if (el.videoWidth && el.videoHeight) setPreviewRatio(el.videoWidth / el.videoHeight);}}/>
            </div>
            <div className="vf-video-details">
              <span className="vf-video-eyebrow">视频素材 <span> / </span> 已选择</span>
              <div><h3>准备好开始创作</h3><p>预览你的口播视频，确认无误后即可识别讲述内容。</p></div>
              <div className="vf-video-file"><Icon name="camera" size={20}/><div><span>已选文件</span><strong title={movie.name}>{movie.name}</strong></div></div>
              <button type="button" className="vf-replace" data-over={drag} onClick={() => picker.current.click()} disabled={busy}
                onDragOver={e => {e.preventDefault(); setDrag(true);}} onDragLeave={() => setDrag(false)}
                onDrop={e => {e.preventDefault(); setDrag(false); choose(e.dataTransfer.files[0]);}}>更换视频 <span>或拖放文件到这里</span></button>
            </div>
          </div> : <button type="button" className="vf-drop" data-over={drag} onClick={() => picker.current.click()} disabled={busy}
            onDragOver={e => {e.preventDefault(); setDrag(true);}} onDragLeave={() => setDrag(false)}
            onDrop={e => {e.preventDefault(); setDrag(false); choose(e.dataTransfer.files[0]);}}>
            <Icon name="camera" size={32}/><strong>{movie?.name || '选择视频或拖到这里'}</strong>
            <span>{movie ? '点击更换文件' : '带原声的竖屏 MP4 或 MOV'}</span>
          </button>}
          <input ref={picker} aria-label="选择本地视频" hidden type="file" accept=".mov,.mp4"
            onChange={e => choose(e.target.files?.[0])}/>
          <p>{limits && `最长 ${limits.seconds} 秒 · 最大 ${Math.round(limits.bytes / 1024**2)} MiB。`}本机自动增强人声并识别讲述内容，原文件保持不变。</p>
        </>}
        {!isIdea && chosenReference}
        <div className="vf-line vf-end">
          {isIdea && <small>{useExternal ? '由外部服务生成整段视频，无法逐镜修改。' : '模型将生成无旁白的二维动画并导出 MP4，可继续对话修改。模型调用可能收费。'}</small>}
          {(error || movieError || audioError) && <p role="alert" className="inline-error">{error || movieError || audioError}</p>}
          <Button type="primary" size="large" htmlType="submit" loading={busy} disabled={disabled}>{action}</Button>
        </div>
      </div> : <div className="source-layout">
        <div className="source-manuscript">
          <div className="source-heading">
            <h2>{article ? '内容来源' : '粘贴讲稿'}</h2>
            {article && <div className="source-type" role="group" aria-label="内容来源">
              {[['text', '粘贴文字'], ['url', '文章链接']].map(([id, label]) =>
                <button type="button" key={id} aria-pressed={sourceType === id} disabled={busy}
                  onClick={() => {setSourceType(id); clearError();}}>{label}</button>)}
            </div>}
          </div>
          {text ? <div className="source-sheet">
            <Input.TextArea id="source-text" aria-label={article ? '文章正文或文字笔记' : '现成讲稿'} disabled={busy}
              placeholder={article ? '在这里粘贴文章正文或文字笔记' : '粘贴你准备念出来的讲稿'} value={sourceText}
              onChange={e => {setSourceText(e.target.value); clearError();}}/>
            {count > 0 && <span id="source-count" className="source-sheet-foot" data-invalid={count > 120000}>
              {count.toLocaleString('zh-CN')} / 120,000</span>}
          </div> : <div className="source-link"><label className="wb-field">
            <span>公开文章或 X 帖子链接</span>
            <Input id="article-url" type="url" required disabled={busy} placeholder="https://…" value={url}
              onChange={e => {setUrl(e.target.value); clearError();}}/></label></div>}
        </div>
        <aside className="source-settings">
          <div className="source-heading"><h2>{article ? '写稿要求' : '使用现成稿件'}</h2>
            {article && <button type="button" className="text-button" onClick={onOpenSettings}>口播模型设置</button>}
          </div>
          {article ? <>
            <Input.TextArea aria-label="写稿要求" maxLength={500} rows={5} disabled={busy} value={scriptBrief}
              onChange={e => setScriptBrief(e.target.value)} placeholder="可选。例如，写给第一次接触这个话题的观众，开头先讲一个生活中的例子。"/>
            <p>先读取内容，确认写稿要求后再调用 AI 生成口播稿。</p>
          </> : <p>适合已经写好稿子、还没录视频的情况。下一步可以直接校稿，然后选择 AI 配音或自己录制。</p>}
          {chosenReference}
          <div className="source-submit">
            {error && <p className="inline-error" role="alert">{error}</p>}
            <Button type="primary" size="large" htmlType="submit" loading={busy} disabled={disabled}>{action}</Button>
          </div>
        </aside>
      </div>}
    </form>
  </section>;
}
