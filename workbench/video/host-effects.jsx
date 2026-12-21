import React, {useCallback, useRef} from 'react';
import {OffthreadVideo, staticFile} from 'remotion';
import {gestureAt, hostGeometry, hostMediaStyle} from './host-layout.mjs';

export const backgroundLabels = {original: '原片', transparent: '透明', solid: '纯色', gradient: '渐变'};
export const backgroundMode = effects => effects?.cutout ? effects.background || 'transparent' : 'original';
export const defaultColor = '#22675e';

export function portraitBackground(effects, checker = false) {
  const mode = backgroundMode(effects);
  const color = effects?.color || defaultColor;
  if (mode === 'solid') return color;
  if (mode === 'gradient') return `radial-gradient(ellipse at 38% 22%, #ffffff66, transparent 70%),
    linear-gradient(155deg, ${color} 28%, #111d29)`;
  return checker && mode === 'transparent'
    ? 'repeating-conic-gradient(#d3d9df 0 25%, #f5f7fa 0 50%) 0 0 / 32px 32px' : 'transparent';
}

// Close-ups can be taller than a circular window. If the original footage
// ends inside the window, expose the underlying artwork beyond its edges.
export function portraitWindow(effects, box, media) {
  const mode = backgroundMode(effects);
  const style = {overflow: 'hidden', borderRadius: box.radius, background: portraitBackground(effects)};
  if (mode === 'transparent') {
    const feather = 'linear-gradient(to bottom, #000 0%, #000 87%, transparent 100%)';
    return {...style, maskImage: feather, WebkitMaskImage: feather};
  }
  // Use a rounded portrait frame when there isn't enough footage for a
  // circle. Keep both shoulders flush with its edges, including on a split.
  const inset = [media.top, box.width - media.width - media.left, box.height - media.height - media.top, media.left];
  if (inset.some(n => n > .01) && box.radius) {
    style.clipPath = `inset(${inset.map(n => Math.max(0, n) + 'px').join(' ')} round ${box.height * .13}px)`;
    style.borderRadius = 0;
  }
  return style;
}

// The matte lives in the upper-right panel of the same decoded image. Using
// one decoder also keeps seeking and Remotion's frame extraction in sync.
export function useMattePainter(media, effects) {
  const canvas = useRef(null);
  const matte = useRef(null);
  const {width, height} = media;
  const {maskWidth, maskHeight} = effects || {};
  const paint = useCallback(source => {
    if (!canvas.current || !maskWidth || ('readyState' in source && source.readyState < 2)) return;
    if (!matte.current) {
      matte.current = document.createElement('canvas');
      matte.current.width = maskWidth;
      matte.current.height = maskHeight;
    }
    const mask = matte.current.getContext('2d', {willReadFrequently: true});
    mask.drawImage(source, width, 0, maskWidth, maskHeight, 0, 0, maskWidth, maskHeight);
    const pixels = mask.getImageData(0, 0, maskWidth, maskHeight);
    // Clip the codec's near-black/near-white noise, preserving soft hair edges.
    for (let i = 0; i < pixels.data.length; i += 4) {
      pixels.data[i + 3] = (pixels.data[i + 1] - 6) * (255 / 243);
    }
    mask.putImageData(pixels, 0, 0);
    const ctx = canvas.current.getContext('2d');
    ctx.globalCompositeOperation = 'copy';
    ctx.drawImage(source, 0, 0, width, height, 0, 0, width, height);
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(matte.current, 0, 0, width, height);
    ctx.globalCompositeOperation = 'source-over';
  }, [width, height, maskWidth, maskHeight]);
  return {canvas, paint};
}

export function portraitSource(hostUrl, effects) {
  return hostUrl ? hostUrl.slice(0, hostUrl.lastIndexOf('/') + 1) + effects.id + '.mp4' : staticFile('host.mp4');
}

export function PortraitVideo({hostUrl, effects, media, offset = 0, style, hidden = false}) {
  const {canvas, paint} = useMattePainter(media, effects);
  const {width, height} = media;
  const src = portraitSource(hostUrl, effects);
  return <>
    <OffthreadVideo src={src} muted trimBefore={offset} onVideoFrame={hidden ? undefined : paint} pauseWhenBuffering
      style={{position: 'absolute', opacity: 0, width: 1, height: 1, pointerEvents: 'none'}}/>
    <canvas ref={canvas} width={width} height={height} style={style}/>
  </>;
}

export const gestureLabels = {point: '食指指向', pinch: '捏合', palm: '张开手掌'};

export function gesturePulse(project, frame) {
  if (!project.hostEffects?.gestures) return 0;
  const box = hostGeometry(project.hostEvents, frame);
  if (box.opacity < .2) return 0;
  const media = hostMediaStyle(box, project.hostMedia);
  let intensity = 0;
  for (const g of project.gestures) {
    const length = Math.min(16, g.end - g.start);
    if (frame < g.start || frame >= g.start + length) continue;
    const pose = gestureAt(g, frame, media);
    if (!pose || pose.x < 0 || pose.x > box.width || pose.y < 0 || pose.y > box.height) continue;
    intensity = Math.max(intensity, Math.sin(Math.PI * (frame - g.start) / length));
  }
  return intensity * box.opacity;
}

export function GestureOverlay({gestures, frame, mediaStyle, width, height, accent = '#d5fa80', debug = false, wrists}) {
  const active = gestures?.filter(g => g.start <= frame && frame < g.end) || [];
  if (!active.length && !debug) return null;
  const unit = Math.min(1, Math.max(.5, Math.min(width, height) / 460));
  return <svg aria-hidden viewBox={`0 0 ${width} ${height}`} width={width} height={height}
    style={{position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden'}}>
    {debug && wrists?.map((path, i) => {
      if (frame < path[0][0] || frame > path.at(-1)[0] + 1) return null;
      const trace = path.filter(p => p[0] <= frame && p[0] > frame - 16);
      const current = trace.at(-1);
      return current && <g key={i} stroke="#66e8ff" fill="none" strokeWidth="4">
        <polyline points={trace.map(([, x, y]) => [x * width, y * height].join(',')).join(' ')} opacity=".65"/>
        <circle cx={current[1] * width} cy={current[2] * height} r="12"/>
      </g>;
    })}
    {active.map(g => {
      const pose = gestureAt(g, frame, mediaStyle);
      if (!pose) return null;
      const {x, y, dx, dy} = pose;
      const age = frame - g.start;
      const strength = Math.min(1, (age + 1) / 3, (g.end - frame) / 3);
      const pulse = Math.min(1, age / 12);
      const angle = Math.atan2(dy, dx) * 180 / Math.PI;
      return <g key={g.hand} transform={`translate(${x} ${y}) scale(${unit})`} opacity={strength}
        stroke={accent} fill="none" strokeWidth="4" strokeLinecap="round"
        style={{filter: 'drop-shadow(0 1px 3px #0d1a22aa)'}}>
        {g.kind === 'point' && <g transform={`rotate(${angle})`}>
          <circle r="10" strokeWidth="3"/>
          <path d={`M17 0 H${31 + pulse * 24}`} strokeDasharray="10 8"/>
          <circle cx={38 + pulse * 24} r="4" fill={accent} stroke="none"/>
        </g>}
        {g.kind === 'pinch' && <>
          <circle r={12 + 22 * (1 - pulse) ** 2}/>
          <circle r="4" fill={accent} stroke="none"/>
        </>}
        {g.kind === 'palm' && <circle r={27 + 46 * pulse} opacity={debug ? .85 : 1 - pulse}/>}
        {debug && <text x="24" y="-32" fontSize="36" stroke="#17211c" strokeWidth="7" paintOrder="stroke"
          fill="white">{gestureLabels[g.kind]}</text>}
      </g>;
    })}
  </svg>;
}
