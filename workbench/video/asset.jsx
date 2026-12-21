import React from 'react';
import {Freeze, Img, OffthreadVideo, Sequence, staticFile} from 'remotion';
import {mediaRect} from './direction.mjs';

const fill = {display: 'block', width: '100%', height: '100%'};

// A media part participates in the same pivot, transforms, clipping and
// stacking order as the rest of its SVG layer. Its playback clock is in frames,
// never the quantized puppet clock used by the cutout renderer.
export function AssetPart({media, part, graphic, highlight, accent}) {
  const [, x, y, width, height, id, trim = 0] = part;
  const asset = media?.assets?.[id];
  if (!asset) throw new Error(`缺少镜内素材 ${id}`);
  const {assetBase, timing, frame, audit} = media;
  const src = assetBase ? assetBase + asset.file : staticFile(asset.file);
  const rect = mediaRect(asset, [x, y, width, height]);
  const video = asset.kind === 'video';
  const available = video ? asset.frames - trim : 0;
  if (video && !(available > 0)) throw new Error(`素材 ${id} 的起始帧超出视频范围`);
  const local = frame - timing.start;
  // The audit preloads and decodes project assets before measuring the DOM.
  // It runs outside Remotion, so it measures the fitted region and source clock.
  return <foreignObject {...rect} data-visual-shape={graphic} data-asset-id={id}
    data-source-frame={video && audit ? trim + Math.min(available - 1, local) : undefined}>
    <div style={{...fill, position: 'relative'}}>
      {!audit && (video ?
        <Sequence from={timing.start} durationInFrames={timing.end - timing.start} layout="none">
          <Freeze frame={available - 1} active={local >= available}>
            <OffthreadVideo src={src} trimBefore={trim} muted style={fill}/>
          </Freeze>
        </Sequence> : <Img src={src} style={fill}/>)}
      {highlight?.rect && <div data-host-protect={highlight.label || '证据高亮'} style={{
        position: 'absolute', left: `${highlight.rect[0] * 100}%`, top: `${highlight.rect[1] * 100}%`,
        width: `${highlight.rect[2] * 100}%`, height: `${highlight.rect[3] * 100}%`,
        boxSizing: 'border-box', border: `2px solid ${accent}`}}/>}
    </div>
  </foreignObject>;
}
