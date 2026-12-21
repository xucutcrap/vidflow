import React from 'react';
import {AbsoluteFill, Freeze, Img, OffthreadVideo, Sequence, staticFile} from 'remotion';
import {evidenceGeometry, hostGeometry, hostMediaStyle} from './host-layout.mjs';
import {GestureOverlay, PortraitVideo, portraitWindow} from './host-effects';

export const programStart = project => project.previewStartFrame ?? project.audioStart ?? 0;

export function LiveHost({project, frame, hostUrl, audit, hostBox}) {
  const offset = programStart(project);
  const box = hostBox ?? hostGeometry(project.hostEvents || [], frame + offset, project.width, project.height);
  // The Player needs the same decoder across hidden spans. Mounting it at
  // the first visible frame forces a seek and stalls the shared audio clock.
  // Offline renders and layout checks need no media for invisible frames.
  const keepPlaying = hostUrl && !audit && project.hostEvents?.some(event => event.mode === 'pip');
  if (box.opacity === 0 && !keepPlaying) return null;
  const src = hostUrl || staticFile('host.mp4');
  const media = hostMediaStyle(box, project.hostMedia);
  const effects = project.hostEffects;
  const cutout = effects?.cutout;
  return <div data-host-layer style={{position: 'absolute', left: box.x, top: box.y,
    width: box.width, height: box.height, ...portraitWindow(effects, box, media),
    opacity: box.opacity, pointerEvents: 'none'}}>
    {!audit && (cutout ? <PortraitVideo hostUrl={hostUrl} effects={effects} offset={offset} hidden={box.opacity === 0}
      media={project.hostMedia} style={media}/> : <OffthreadVideo src={src} trimBefore={offset} muted style={media}/>)}
    {!audit && box.opacity > 0 && effects?.gestures && <GestureOverlay gestures={project.gestures} frame={frame + offset}
      width={box.width} height={box.height} mediaStyle={media} accent={project.referenceRender?.theme?.palette?.accent}/>}
  </div>;
}

export function LiveEvidence({project, scene, frame, assetBase, audit, pulse = 0}) {
  const asset = project.assets[scene.assetId];
  const {media, beat, highlight} = evidenceGeometry(asset, scene.beats, frame);
  const src = assetBase ? assetBase + asset.file : staticFile(asset.file);
  const style = {position: 'absolute', left: media.x, top: media.y, width: media.width, height: media.height};
  const trim = asset.kind === 'video' ? Math.min(asset.frames - 1, Math.round(scene.trim * project.fps)) : 0;
  const available = asset.frames - trim;
  return <AbsoluteFill style={{background: '#171d1c', overflow: 'hidden'}}>
    {asset.kind === 'image' ? (audit ? <img src={src} alt="" style={style}/> : <Img src={src} style={style}/>) :
      !audit &&
        <Sequence from={scene.start} durationInFrames={scene.end - scene.start} layout="none">
          <Freeze frame={available - 1} active={frame - scene.start >= available}>
            <OffthreadVideo src={src} trimBefore={trim} muted style={style}/>
          </Freeze>
        </Sequence>}
    {highlight && highlight[2] > 0 && highlight[3] > 0 && <div data-host-protect={beat.label}
      style={{position: 'absolute', left: highlight[0], top: highlight[1], width: highlight[2],
        height: highlight[3], boxSizing: 'border-box', border: '4px solid #d3f28b',
        boxShadow: `0 0 ${24 * pulse}px ${5 * pulse}px #d3f28b95, 0 0 0 2000px #07121039`, borderRadius: 6}}/>}
    <div data-layout-text style={{position: 'absolute', top: 106, left: 72, color: '#f6faf5', background: '#171d1c',
      padding: '3px 12px', fontSize: 27, maxWidth: 780, whiteSpace: 'nowrap', overflow: 'hidden',
      textOverflow: 'ellipsis'}}>{asset.kind === 'video' ? '真实录屏' : '真实截图'} · {asset.name}</div>
  </AbsoluteFill>;
}

export function LiveCaption({cue}) {
  return <div style={{position: 'absolute', top: 1550, left: 90, right: 90, display: 'flex',
    justifyContent: 'center', textAlign: 'center', lineHeight: 1.17}}>
    <span data-layout-caption style={{padding: '10px 20px', background: '#111a19ed', color: 'white',
      borderRadius: 12, fontSize: 49, fontWeight: 660, overflowWrap: 'anywhere'}}>{cue.text}</span>
  </div>;
}
