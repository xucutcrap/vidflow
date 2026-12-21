import React from 'react';
import {Easing, Freeze, Img, interpolate, OffthreadVideo, Sequence, staticFile} from 'remotion';

const ink = '#192b29';
const secondary = '#4c625c';
const paper = '#e9eee6';
const accent = '#c5f276';
const oxide = '#315d3f';
const inset = 84;
const mono = '"SF Mono", "Menlo", monospace';
const fontStacks = {
  sans: '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", sans-serif',
  serif: '"Songti SC", "Noto Serif CJK SC", serif',
  mono: '"SF Mono", "Menlo", "PingFang SC", monospace',
};

function resolveTheme(project) {
  const ref = project?.referenceTheme;
  const studio = project?.explainerCinemaVersion === 1;
  if (!ref) {
    return {
      isRef: false,
      studio,
      dark: studio,
      bg: studio ? 'radial-gradient(ellipse at 40% 40%, #3f4939, #1f2920 72%, #111811)' : paper,
      bgHex: studio ? '#1f2920' : paper,
      text: studio ? '#f4eddb' : ink,
      secondary: studio ? '#c5d1c0' : secondary,
      accent: studio ? '#d1b57d' : oxide,
      brightAccent: accent,
      cardActiveBg: 'radial-gradient(ellipse at 96% 0%, #41634b, #192b29 72%)',
      cardActiveFg: '#f3faed',
      cardIdleBg: '#f4f7ee',
      cardDimBg: '#e0e8de',
      cardBorder: '#afc1af',
      cardRadius: '4px 31px 4px 4px',
      titleFont: studio ? fontStacks.serif : undefined,
      titleWeight: studio ? 600 : 790,
      titleAlign: 'left',
      accentBar: true,
      backgroundStyle: 'grid',
      caption: null,
    };
  }
  const pal = ref.palette || {};
  const dark = ref.mode === 'dark';
  const bgHex = pal.bg || (dark ? '#14171c' : '#f4f2ec');
  const bodyHex = pal.body || (dark ? '#1f252e' : '#ffffff');
  const metalHex = pal.metal || (dark ? '#495464' : '#c6cbd2');
  const paperHex = pal.paper || '#f5f7fa';
  const accentHex = pal.accent || '#5ce1e6';
  const inkHex = pal.ink || '#16191d';
  const cardStyle = ref.cardStyle || 'rounded';
  const cardRadius = cardStyle === 'sharp' ? '2px' : cardStyle === 'terminal' ? '10px' : cardStyle === 'editorial' ? '4px' : '16px';
  const typo = ref.typography || {};
  const bgStyle = ref.backgroundStyle || 'grid';
  const bgValue = bgStyle === 'radial'
    ? `radial-gradient(ellipse at 35% 32%, ${bodyHex}, ${bgHex} 76%)`
    : bgHex;
  return {
    isRef: true,
    studio,
    dark,
    bg: bgValue,
    bgHex,
    text: dark ? paperHex : inkHex,
    secondary: dark ? metalHex : '#4b5563',
    accent: accentHex,
    brightAccent: accentHex,
    cardActiveBg: dark ? bodyHex : inkHex,
    cardActiveFg: paperHex,
    cardIdleBg: dark ? `${bodyHex}cc` : '#ffffff',
    cardDimBg: dark ? `${bodyHex}77` : '#eceef2',
    cardBorder: metalHex,
    cardRadius,
    titleFont: fontStacks[typo.titleFont] || fontStacks.sans,
    titleWeight: typo.titleWeight || 760,
    titleAlign: typo.titleAlign || 'left',
    accentBar: typo.accentBar !== false,
    backgroundStyle: bgStyle,
    caption: ref.captionStyle || null,
  };
}

const ease = (frame, start, length = 14) => interpolate(frame, [start, start + length], [0, 1],
  {extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.out(Easing.cubic)});

function FrameGrid({theme}) {
  if (theme?.isRef) {
    if (theme.backgroundStyle === 'solid' || theme.backgroundStyle === 'radial') return null;
    if (theme.backgroundStyle === 'dots') {
      const dotColor = theme.dark ? 'rgba(255,255,255,0.08)' : 'rgba(20,24,28,0.09)';
      return <div aria-hidden style={{position: 'absolute', inset: 0, pointerEvents: 'none',
        backgroundImage: `radial-gradient(${dotColor} 1.5px, transparent 1.5px)`, backgroundSize: '30px 30px'}}/>;
    }
    const lineColor = theme.dark ? 'rgba(255,255,255,0.05)' : 'rgba(20,24,28,0.06)';
    return <div aria-hidden style={{position: 'absolute', inset: 0, pointerEvents: 'none',
      background: `repeating-linear-gradient(90deg, transparent 0 35px, ${lineColor} 35px 36px), repeating-linear-gradient(0deg, transparent 0 35px, ${lineColor} 35px 36px)`}}/>;
  }
  return <div aria-hidden style={{position: 'absolute', inset: 0, pointerEvents: 'none',
    background: 'radial-gradient(ellipse at 30% 32%, #fcfff047 0%, transparent 68%), repeating-linear-gradient(90deg, transparent 0 33px, #315d3f0b 33px 34px), repeating-linear-gradient(0deg, transparent 0 33px, #315d3f0b 33px 34px)'}}/>;
}

function Mechanism({scene, frame, index, theme}) {
  const count = scene.beats.length;
  const stride = count === 4 ? 194 : 260;
  const progress = index >= 0 ? ease(frame, scene.beats[index].frame, 11) : 0;
  const travel = index <= 0 ? 0 : (index - 1 + progress) * stride;
  return <div style={{position: 'absolute', top: 468, left: inset, right: inset}}>
    <div aria-hidden style={{position: 'absolute', top: 63, left: 40, width: 3,
      height: (count - 1) * stride, background: theme.isRef ? theme.cardBorder : '#a9bdae'}}/>
    <div aria-hidden style={{position: 'absolute', top: 63, left: 40, width: 3, height: travel, background: theme.accent}}/>
    {scene.beats.map((beat, i) => {
      const active = i === index;
      const visible = i <= index;
      const valueSize = beat.value.length > 41 ? 36 : beat.value.length > 22 ? 44 : 55;
      const entrance = active ? progress : 1;
      return <div key={beat.cue} style={{position: 'absolute', top: i * stride, left: 0, right: 0}}>
        <div aria-hidden style={{position: 'absolute', left: 23, top: 48, width: 36, height: 36,
          display: 'grid', placeItems: 'center', borderRadius: '50%', boxSizing: 'border-box',
          border: `2px solid ${visible ? theme.accent : theme.cardBorder}`, color: visible ? theme.text : theme.secondary,
          background: visible ? (theme.isRef ? theme.cardIdleBg : '#dceacd') : theme.bgHex, font: `17px ${mono}`}}>{i + 1}</div>
        <div style={{position: 'absolute', left: 91, right: 0, minHeight: count === 4 ? 164 : 203,
          padding: count === 4 ? '19px 32px 17px' : '27px 39px 25px',
          boxSizing: 'border-box', borderRadius: theme.cardRadius,
          border: `2px solid ${active ? theme.accent : visible ? theme.cardBorder : theme.cardDimBg}`,
          background: active ? theme.cardActiveBg : visible ? theme.cardIdleBg : theme.cardDimBg,
          color: active ? theme.cardActiveFg : theme.text, boxShadow: active ? '0 16px 34px rgba(0,0,0,0.28)' : 'none'}}>
          <div data-layout-text style={{fontSize: count === 4 ? 26 : 30, lineHeight: 1.16, fontWeight: 680,
            marginBottom: count === 4 ? 8 : 13,
            color: active ? theme.brightAccent : theme.secondary}}>{beat.label}</div>
          {visible && <div data-layout-text style={{fontSize: count === 4 ? Math.min(valueSize, beat.value.length > 36 ? 33 : 41) : valueSize,
            fontWeight: 730, lineHeight: 1.12, overflowWrap: 'anywhere',
            transform: `translateY(${12 * (1 - entrance)}px)`, opacity: .24 + .76 * entrance}}>{beat.value}</div>}
          {active && <div aria-hidden style={{position: 'absolute', inset: 'auto 0 0', height: 3,
            background: theme.brightAccent, transformOrigin: 'left', transform: `scaleX(${progress})`}}/>}
        </div>
      </div>;
    })}
    {index > 0 && count > 1 && progress < 1 && <span aria-hidden style={{position: 'absolute',
      top: 58 + travel, left: 36, width: 11, height: 11, borderRadius: '50%', background: theme.brightAccent,
      boxShadow: `0 0 0 3px ${theme.accent}`}}/>}
  </div>;
}

const screen = {width: 912, height: 654};

function viewport(asset, rect) {
  const fit = Math.min(screen.width / asset.width, screen.height / asset.height);
  let scale = fit;
  if (rect) {
    scale = Math.max(fit, Math.min(fit * 3.6, screen.width * .86 / (rect[2] * asset.width),
      screen.height * .79 / (rect[3] * asset.height)));
  }
  const width = asset.width * scale;
  const height = asset.height * scale;
  const center = (span, size, fraction) => size <= span ? (span - size) / 2 :
    Math.min(0, Math.max(span - size, span / 2 - size * fraction));
  return {width, height, left: center(screen.width, width, rect ? rect[0] + rect[2] / 2 : .5),
    top: center(screen.height, height, rect ? rect[1] + rect[3] / 2 : .5)};
}

function Evidence({scene, asset, frame, index, assetBase, audit, fps}) {
  const beat = scene.beats[index];
  const rect = beat?.rect;
  const progress = beat ? ease(frame, beat.frame, 10) : 1;
  const from = viewport(asset, scene.beats[index - 1]?.rect);
  const to = viewport(asset, rect);
  const media = Object.fromEntries(Object.entries(to).map(([key, value]) =>
    [key, from[key] + (value - from[key]) * progress]));
  const mediaStyle = {position: 'absolute', ...media, display: 'block'};
  const src = assetBase ? assetBase + asset.file : staticFile(asset.file);
  const trim = asset.kind === 'video' ? Math.min(asset.frames - 1, Math.round(scene.trim * fps)) : 0;
  return <div style={{position: 'absolute', top: 468, left: inset, width: screen.width}}>
    <div style={{padding: '18px 26px', color: '#eef5ec', background: ink, borderRadius: '8px 8px 0 0'}}>
      <div data-layout-text style={{fontSize: 26, fontWeight: 650, overflowWrap: 'anywhere'}}>
        {asset.kind === 'video' ? '真实录屏' : '真实截图'} · {asset.name.length > 31 ? asset.name.slice(0, 30) + '…' : asset.name}
      </div>
    </div>
    <div style={{width: screen.width, height: screen.height, overflow: 'hidden', position: 'relative',
      background: '#101b19', boxShadow: '0 20px 44px #25352935', borderRadius: '0 0 8px 8px'}}>
      {asset.kind === 'image' ? (audit ? <img src={src} style={mediaStyle} alt=""/> : <Img src={src} style={mediaStyle}/>) :
        audit ? <video src={src} style={mediaStyle} muted preload="metadata"/> :
          <Sequence from={scene.start} durationInFrames={scene.end - scene.start} layout="none">
            <Freeze frame={asset.frames - trim - 1} active={frame - scene.start >= asset.frames - trim}>
              <OffthreadVideo src={src} trimBefore={trim} muted style={mediaStyle}/>
            </Freeze>
          </Sequence>}
      {rect && <div aria-hidden style={{position: 'absolute',
        left: media.left + rect[0] * media.width, top: media.top + rect[1] * media.height,
        width: rect[2] * media.width, height: rect[3] * media.height, boxSizing: 'border-box',
        border: `4px solid ${accent}`, borderRadius: 6, boxShadow: '0 0 0 400px #0c19193d',
        opacity: .45 + .55 * progress}}/>}
    </div>
    {beat && <div style={{display: 'flex', alignItems: 'center', gap: 17, marginTop: 26}}>
      <span aria-hidden style={{width: 18, height: 18, border: `3px solid ${oxide}`, borderRadius: 4}}/>
      <span data-layout-text style={{fontSize: 33, fontWeight: 680}}>{beat.label}</span>
    </div>}
  </div>;
}

export function ExplainerPicture({project, scene, frame, assetBase, audit}) {
  const index = scene.beats.findLastIndex(beat => frame >= beat.frame);
  const evidence = scene.shotType === 'evidence';
  const kind = project.scenario.shotTypes[scene.shotType];
  const theme = resolveTheme(project);
  return <div style={{position: 'absolute', inset: 0, background: theme.bg, color: theme.text}}>
    <FrameGrid theme={theme}/>
    <header style={{position: 'absolute', top: 172, left: inset, right: inset, textAlign: theme.titleAlign}}>
      <div style={{display: 'flex', alignItems: 'center', justifyContent: theme.titleAlign === 'center' ? 'center' : 'flex-start',
        gap: 17, marginBottom: 23, color: theme.accent}}>
        {theme.accentBar && <span aria-hidden style={{width: 24, height: 6, background: theme.accent}}/>}
        <span data-layout-text style={{fontSize: 28, fontWeight: 730, letterSpacing: 2}}>{kind}</span>
      </div>
      <div data-layout-text style={{fontSize: scene.title.length > 13 ? 69 : 79, fontWeight: theme.titleWeight,
        fontFamily: theme.titleFont,
        lineHeight: 1.12, letterSpacing: -2, overflowWrap: 'anywhere'}}>{scene.title}</div>
    </header>
    {evidence ? <Evidence key={scene.start} scene={scene} asset={project.assets[scene.assetId]} frame={frame} index={index}
      assetBase={assetBase} audit={audit} fps={project.fps}/> : <Mechanism scene={scene} frame={frame} index={index} theme={theme}/>}
    <div style={{position: 'absolute', top: 1362, left: inset, right: inset, borderTop: `2px solid ${theme.cardBorder}`,
      paddingTop: 26, display: 'flex', gap: 21, alignItems: 'baseline'}}>
      <span aria-hidden style={{color: theme.accent, fontSize: 36}}>↳</span>
      <span data-layout-text style={{fontSize: 39, lineHeight: 1.25, fontWeight: 720, overflowWrap: 'anywhere'}}>{scene.takeaway}</span>
    </div>
  </div>;
}

export function ExplainerCaption({cue, theme}) {
  const cap = theme?.captionStyle;
  if (!cap) {
    return <div style={{position: 'absolute', left: 88, right: 88, bottom: 139,
      color: '#f6faef', textAlign: 'center', fontSize: 47, lineHeight: 1.52, fontWeight: 660}}>
      <span data-layout-caption style={{background: ink, padding: '7px 16px', borderRadius: 5,
        boxDecorationBreak: 'clone', WebkitBoxDecorationBreak: 'clone'}}>{cue.text}</span>
    </div>;
  }
  const bottom = cap.position === 'mid-lower' ? 236 : 148;
  const outline = cap.variant === 'outline';
  const radius = cap.variant === 'pill' ? 999 : cap.variant === 'bar' ? 4 : 8;
  const bg = outline ? 'transparent' : cap.variant === 'minimal' ? `${cap.bg || '#101418'}b8` : (cap.bg || ink);
  return <div style={{position: 'absolute', left: 82, right: 82, bottom,
    color: cap.fg || '#ffffff', textAlign: 'center', fontSize: 47, lineHeight: 1.48, fontWeight: 700,
    textShadow: outline ? '0 3px 12px rgba(0,0,0,0.92), 0 0 3px rgba(0,0,0,0.95)' : 'none'}}>
    <span data-layout-caption style={{background: bg, padding: outline ? '2px 8px' : '8px 20px', borderRadius: radius,
      boxDecorationBreak: 'clone', WebkitBoxDecorationBreak: 'clone'}}>{cue.text}</span>
  </div>;
}
