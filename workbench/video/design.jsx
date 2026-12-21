import {Cutout} from './cutouts';
import {AssetPart} from './asset';
import React from 'react';
import {layerPose} from './layer-pose.mjs';

function Part({part, graphic, seconds, media}) {
  const [type, a, b, c, d, e, f] = part;
  switch (type) {
    case 'asset': return <AssetPart {...{part, graphic, media}}/>;
    case 'cutout': return <Cutout {...{part, graphic, seconds}}/>;
    case 'rect': return <rect data-visual-shape={f !== 'none' ? graphic : undefined} x={a} y={b} width={c} height={d} rx={e} fill={f}/>;
    case 'circle': return <circle data-visual-shape={d !== 'none' ? graphic : undefined} cx={a} cy={b} r={c} fill={d}/>;
    case 'ellipse': return <ellipse data-visual-shape={e !== 'none' ? graphic : undefined} cx={a} cy={b} rx={c} ry={d} fill={e}/>;
    case 'path': return <path data-visual-shape={b !== 'none' || (c !== 'none' && d > 0) ? graphic : undefined}
      d={a} fill={b} stroke={c} strokeWidth={d} strokeLinecap="round" strokeLinejoin="round"/>;
    case 'text': return <text data-layout-text data-visual-text={graphic} x={a} y={b} fontSize={c} fill={d} textAnchor="middle" fontWeight={650}>{e}</text>;
    default: return null;
  }
}

function AnimatedLayer({layer, progress, index, glow, seconds, duration, media}) {
  const {keys, parts, pivot: [px, py]} = layer;
  const [x, y, scale, angle, opacity] = layerPose(keys, progress, layer.flow);
  // Run a puppet's local action from its entrance, even after a long hidden lead-in.
  const entrance = keys.findIndex(key => key[5] > 0);
  const elapsed = Math.max(0, seconds - (entrance > 0 ? keys[entrance-1][0]*duration : 0));
  const focus = layer.role === 'focus' || (!layer.role && keys.length > 1);
  return <g opacity={opacity} data-host-focus={focus ? '关键动画' : undefined} style={focus && glow ? {filter: glow} : undefined}
    transform={`translate(${x} ${y}) translate(${px} ${py}) rotate(${angle}) scale(${scale}) translate(${-px} ${-py})`}>
    {parts.map((part, i) => <Part key={i} part={part} media={media} seconds={Math.floor(elapsed*12)/12} graphic={index === undefined ? undefined : `${index}:${i}`}/>)}
  </g>;
}

export function DesignedScene({scene, frame, viewBox = '0 0 540 960', inspectGraphics = false, glow, seconds = 0, duration = 0, media,
  progress = (frame - scene.start) / Math.max(1, scene.end - scene.start - 1)}) {
  return <svg viewBox={viewBox} width="100%" height="100%">
    {scene.layers.map((layer, index) => <AnimatedLayer key={index} layer={layer} progress={progress}
      index={inspectGraphics ? index : undefined} glow={glow} seconds={seconds} duration={duration} media={media}/>)}
  </svg>;
}
