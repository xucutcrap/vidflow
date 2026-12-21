import React, {useEffect, useRef, useState} from 'react';
import {Select} from 'antd';
import {editableHostCrop, hostMediaStyle, hostZoomLimits} from '../video/host-layout.mjs';
import {backgroundMode, portraitBackground, portraitSource, portraitWindow, useMattePainter} from '../video/host-effects';

const positions = [['top-left', '左上'], ['top-right', '右上'], ['bottom-left', '左下'], ['bottom-right', '右下']];
export const compositionLabels = {presenter: '真人主导', inset: '伴随小窗', split: '上下分区', visual: '纯动画 / 素材'};
export const hostLabel = event => compositionLabels[event.composition] || (event.mode === 'pip' ? '伴随小窗' : '纯动画 / 素材');
const preferences = [
  ['出镜偏好', ['智能安排', '真人为主', '动画为主', '尽量保留真人']],
  ['呈现方式', ['自动选择', '优先伴随小窗', '优先上下分区', '优先真人主导']],
  ['交互强度', ['自然', '克制，减少换位', '丰富，随讲解重点联动收放']],
];

export function hostFeedback(values, feedback) {
  const selected = preferences.flatMap(([name, options]) =>
    values[name] && values[name] !== options[0] ? [name + '为' + values[name]] : []);
  return selected.length ? [selected.join('，') + '。', feedback].filter(Boolean).join('\n') : feedback;
}

export function HostPreferences({values, onChange, disabled, excess}) {
  return <div className="wb-form-stack">
    {preferences.map(([name, options]) => <label className="wb-field" key={name}>
      <span>{name}</span>
      <Select aria-label={name} value={values[name] || options[0]} disabled={disabled}
        onChange={value => onChange({...values, [name]: value})}
        options={options.map(value => ({value, label:value}))}/>
    </label>)}
    {excess > 0 && <small className="inline-error" role="alert">偏好和导演要求合计超过 500 字，请精简 {excess} 字。</small>}
  </div>;
}

export function compositionPatch(composition) {
  return {composition, mode: composition === 'visual' ? 'hidden' : 'pip',
    size: {presenter: .48, inset: .24, split: .54, visual: .24}[composition],
    placement: undefined, locked: false, autoLayout: undefined, dip: undefined};
}

export function storyboardEvents(scenes, draft) {
  return draft.flatMap(event => {
    if (event.mode !== 'pip' && event.mode !== 'hidden') return [];
    if (event.beatRef) {
      const [i, j] = event.beatRef;
      const beat = scenes[i]?.beats[j];
      return beat ? [{...event, cue: beat.cue, wordId: null}] : [];
    }
    const boundary = /^scene-(\d+)$/.exec(event.id);
    if (!boundary) return [event];
    const scene = scenes[Number(boundary[1])];
    return scene ? [{...event, cue: scene.anchor, wordId: null, frameOffset: 0}] : [];
  });
}

function FramingStill({media, crop, frame, event}) {
  const videoRef = useRef(null);
  const {canvas, paint} = useMattePainter(media, media.effects);
  const cutout = media.effects?.cutout;
  const seek = () => {
    const video = videoRef.current;
    if (video?.readyState) video.currentTime = Math.min(media.duration - 1 / media.fps, frame / media.fps);
  };
  useEffect(seek, [media, frame]);
  const side = 176;
  const split = event.composition === 'split';
  const height = split ? side * event.size : side;
  const transparent = backgroundMode(media.effects) === 'transparent';
  const box = {width: side, height, cx: crop.x, cy: crop.y, zoom: crop.zoom,
    radius: split || transparent ? 0 : side / 2, cutout: transparent, faceBounds: event.faceBounds};
  const style = hostMediaStyle(box, media);
  return <div aria-label="真人取景预览" style={{position: 'relative', width: side, height,
    marginInline: 'auto', ...portraitWindow(media.effects, box, style), background: portraitBackground(media.effects, true)}}>
    <video ref={videoRef} onLoadedMetadata={seek} src={cutout ? portraitSource(media.videoUrl, media.effects) : media.videoUrl}
      onLoadedData={e => paint(e.currentTarget)} onSeeked={e => paint(e.currentTarget)}
      muted playsInline preload="auto" style={cutout ? {opacity: 0, width: 1, height: 1} : style}/>
    {cutout && <canvas ref={canvas} width={media.width} height={media.height} style={style}/>}
  </div>;
}

export function HostEvents({events, aligned, issues, words, selected, anchor, beats, start, end, locked, onChange, media}) {
  const [previewId, setPreviewId] = useState(null);
  const boundaryId = `scene-${selected}`;
  const frameById = new Map((aligned || []).map(event => [event.id, event]));
  const visible = events.filter(event => {
    if (event.beatRef) return event.beatRef[0] === selected;
    if (event.id === boundaryId) return true;
    if (event.id.startsWith('scene-')) return false;
    const frame = frameById.get(event.id)?.frame;
    return frame === undefined ? event.editorScene === selected || event.editorScene === undefined : frame >= start && frame < end;
  });
  const update = (id, patch) => onChange(events.map(event => event.id === id ? {...event, ...patch} : event));

  return <section className="wb-form-stack wb-host-events" aria-label="主讲人">
    <strong>真人与动画</strong>
    {!visible.length && <small className="wb-muted-copy">{selected === 0 ? '开场默认隐藏真人' : '延续上一镜的出镜状态'}</small>}
    {!visible.some(event => event.id === boundaryId || frameById.get(event.id)?.frame === start) && <button className="secondary" disabled={locked || !anchor.trim()}
      onClick={() => onChange([...events, {id: boundaryId, cue: anchor, mode: 'pip', position: 'top-left',
        transition: 'cut', durationFrames: 0}])}>设置{selected === 0 ? '开场' : '切镜时的'}构图</button>}
    {visible.map(event => {
      const resolved = frameById.get(event.id);
      const boundary = event.id === boundaryId;
      const mode = event.mode;
      const layout = event.composition || (mode === 'pip' ? 'inset' : 'visual');
      const crop = editableHostCrop(event.crop, resolved?.crop || media?.hostFraming?.crop);
      const previewing = previewId === event.id;
      function changeCrop(next) {
        if (media?.videoUrl && !previewing) setPreviewId(event.id);
        update(event.id, {crop: next});
      }
      return <details className="wb-host-event" key={event.id} open>
        <summary>{boundary ? '切镜时' : event.cue || '镜内事件'} · {hostLabel(resolved || event)}
          {resolved && ` · 帧 ${resolved.frame}`}</summary>
        <div className="wb-form-stack">
          {event.beatRef && <label className="wb-field"><span>联动拍点</span>
            <Select aria-label="联动拍点" disabled={locked} value={event.beatRef[1]}
              onChange={i => update(event.id, {beatRef:[selected,i], cue:beats[i].cue, frameOffset:0})}
              options={beats.map((beat,i) => ({value:i,label:`第 ${i+1} 拍 · ${beat.cue}`}))}/>
          </label>}
          {!boundary && !event.beatRef && <>
            <label className="wb-field"><span>触发原话</span><input value={event.cue} disabled={locked}
              onChange={e => update(event.id, {cue: e.target.value, wordId: null})}/></label>
            <label className="wb-field"><span>选择词项（消除重复原话歧义）</span>
              <Select aria-label="选择词项" value={event.wordId || ''} disabled={locked}
                showSearch={{optionFilterProp:'label'}} onChange={id => {
                  const word = words.find(item => item.id === id);
                  update(event.id, {wordId:word?.id ?? null, cue:word?.text.trim() ?? event.cue});
                }} options={[{value:'',label:'按原话匹配'}, ...words.map(word => ({
                  value:word.id, label:`${(word.begin_time / 1000).toFixed(2)} 秒 · ${word.text}`,
                }))]}/>
            </label>
          </>}
          {!boundary && <label className="wb-field"><span>微调帧数（−15 至 15）</span>
              <input type="number" min={-15} max={15} value={event.frameOffset || 0} disabled={locked}
                onChange={e => update(event.id, {frameOffset: Number(e.target.value)})}/>
            </label>}
          <label className="wb-field">
            <span>构图方式</span><Select aria-label="构图方式" value={layout} disabled={locked}
              onChange={value => update(event.id, compositionPatch(value))}
              options={Object.entries(compositionLabels).map(([value,label]) => ({value,label}))}/>
          </label>
          {resolved && resolved.composition !== layout && <small className="wb-muted-copy">
            为避开重点内容，已自动改用{hostLabel(resolved)}。</small>}
          {resolved?.dip && <small className="wb-muted-copy">跨区移动经过主体，已改为原地淡出后在新位置回归。</small>}
          {mode === 'pip' && <>
            <div className="wb-live-actions">
              <small className="wb-muted-copy">{layout === 'split' ? '分区高度占画宽' : media?.effects?.cutout ? '人像区域宽度' : '圆窗宽度'} {Math.round((resolved?.size ?? event.size ?? .24) * 100)}%</small>
              {(event.placement || event.locked) && <button type="button" className="text-button" disabled={locked}
                onClick={() => update(event.id, {placement: undefined, locked: false})}>自动落位</button>}
            </div>
            {media?.videoUrl && <button type="button" className="secondary" aria-expanded={previewing}
              onClick={() => setPreviewId(previewing ? null : event.id)}>
              {previewing ? '收起取景预览' : '预览真人取景'}
            </button>}
            {media?.videoUrl && previewing && <FramingStill media={media} crop={crop} event={resolved || event}
              frame={resolved?.frame ?? start ?? 0}/>}
            {resolved?.faceBounds && <small className="wb-muted-copy">
              {resolved.untracked ? '人脸跟踪不稳定，默认保留完整画面。' : '缩放和偏移会限制在脸部安全范围内。'}
            </small>}
            <label className="wb-field"><span>人物远近 {Math.round(crop.zoom * 100)}%</span>
              <input type="range" min={hostZoomLimits[0]} max={hostZoomLimits[1]} step={.001} value={crop.zoom} disabled={locked}
                onChange={e => changeCrop({...crop, zoom: Number(e.target.value)})}/>
            </label>
            {['x', 'y'].map((axis, index) => <label className="wb-field" key={axis}><span>人物取景{index ? '上下' : '左右'}</span>
              <input type="range" min={0} max={1} step={.001} value={crop[axis]} disabled={locked}
                onChange={e => changeCrop({...crop, [axis]: Number(e.target.value)})}/>
            </label>)}
            {event.crop && <button type="button" className="text-button" disabled={locked}
              onClick={() => changeCrop(undefined)}>
              {media?.hostFraming?.method === 'vision' ? '恢复自动人脸取景' : '恢复默认取景'}
            </button>}
          </>}
          <label className="wb-field"><span>切换方式</span><Select aria-label="切换方式" value={event.transition} disabled={locked}
            onChange={transition => update(event.id, {transition, durationFrames:transition === 'ease' ? 10 : 0})}
            options={[{value:'cut',label:'硬切'}, {value:'ease',label:'平滑'}]}/></label>
          {event.transition === 'ease' && <label className="wb-field"><span>转场帧数</span>
            <input type="number" min={6} max={18} value={event.durationFrames} disabled={locked}
              onChange={e => update(event.id, {durationFrames: Number(e.target.value)})}/>
          </label>}
          {event.reason && <p className="wb-muted-copy">{event.reason}</p>}
          <div className="wb-live-actions">
            <button className="text-button" disabled={locked}
              onClick={() => onChange(events.filter(item => item.id !== event.id))}>移除事件</button>
          </div>
          {(issues || []).filter(issue => issue.eventId === event.id).map(issue => <small className="wb-muted-copy"
            key={`${issue.frame}:${issue.object}`}>
            帧 {issue.frame} · 遮挡{issue.object} · 建议{positions.find(([id]) => id === issue.suggestion)?.[1] || issue.suggestion}
          </small>)}
        </div>
      </details>;
    })}
    {beats.map((beat, i) => !visible.some(event => event.beatRef?.[1] === i ||
      (beat.frame != null && frameById.get(event.id)?.frame === beat.frame)) &&
      <button type="button" className="text-button" key={i} disabled={locked || !beat.cue.trim()} onClick={() =>
        onChange([...events, {id: crypto.randomUUID(), beatRef: [selected, i], cue: beat.cue,
          ...compositionPatch('inset'), position: 'top-right', transition: 'ease', durationFrames: 10}])}>
        第 {i + 1} 拍添加联动 · {beat.cue}</button>)}
    {end > start && <button className="secondary" disabled={locked} onClick={() => {
      const word = words.find(item => item.begin_time / 1000 * 30 >= Math.min(end - 1, start + 12) &&
        item.begin_time / 1000 * 30 < end);
      onChange([...events, {id: crypto.randomUUID(), editorScene: selected, mode: 'pip', position: 'top-right',
        transition: 'cut', durationFrames: 0, cue: word?.text.trim() ?? '', wordId: word?.id ?? null}]);
    }}>按其他原话添加出镜事件</button>}
  </section>;
}
