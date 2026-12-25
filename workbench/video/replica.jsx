import React from 'react';
import {Easing, Freeze, Img, interpolate, OffthreadVideo, Sequence, staticFile} from 'remotion';
import {PaperBackdrop, PaperGrain} from './collage';
import {Archive} from './archive';
import {DesignedScene} from './design';
import {AssetPart} from './asset';
import {beatTiming, motionProgress} from './beat-motion.mjs';
import {cameraPose, currentReplica, slideAt} from './direction.mjs';
import {hostFramingVersion} from './host-layout.mjs';
import {captionInArtwork, emphasis} from './reference-caption.mjs';

const fonts = {
  sans: '"PingFang SC", "Noto Sans CJK SC", sans-serif',
  serif: '"Songti SC", "Noto Serif CJK SC", serif',
  mono: 'Menlo, "PingFang SC", monospace',
};
const paperFont = 'Kaiti SC, "PingFang SC", sans-serif';
const clamp = {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'};

export {currentReplica};

export function currentScenarioVisuals(job, timeline) {
  if (!timeline) return false;
  if (job.productionMode === 'live_host' &&
      (timeline.recordingRevision !== job.recording?.recordingRevision ||
       timeline.transcriptRevision !== job.recording?.transcriptRevision ||
       ['id', 'cutout', 'gestures', 'background', 'color'].some(key => timeline.hostEffects?.[key] !== job.recording?.media?.effects?.[key]) ||
       timeline.hostFramingVersion !== hostFramingVersion)) return false;
  return job.referenceProfile || job.scenario?.id === 'reference-replica'
    ? currentReplica(timeline) : timeline.explainerCinemaVersion === 1;
}

function design(project, family) {
  const {theme} = project.referenceRender;
  const paper = family === 'paper-workbench';
  const screen = family === 'screen-demo';
  const dashboard = family === 'dashboard';
  const {palette} = theme;
  const dark = theme.mode === 'dark';
  return {
    paper, screen, dashboard, dark, palette,
    font: paper ? paperFont : fonts[theme.typography?.titleFont] || fonts.sans,
    background: theme.backgroundStyle === 'radial'
      ? `radial-gradient(ellipse at 22% 0%, ${palette.body}98, transparent 76%), ${palette.bg}` : palette.bg,
    texture: theme.backgroundStyle === 'dots' ? `radial-gradient(${palette.ink}20 1px, transparent 1px)`
      : theme.backgroundStyle === 'grid' ? `linear-gradient(${palette.metal}16 1px, transparent 1px),
           linear-gradient(90deg,${palette.metal}16 1px, transparent 1px)` : undefined,
    foreground: dark ? palette.paper : palette.ink,
    panel: paper || screen || !dark ? palette.paper : `${palette.body}35`,
    panelInk: paper || screen || !dark ? palette.ink : palette.paper,
    border: paper ? palette.ink : dashboard ? `${palette.accent}80` : palette.metal,
    radius: theme.cardStyle === 'sharp' ? 2 : paper ? 13 : 10,
  };
}

function ComicGutter({comic, palette, unit}) {
  return <div data-comic-gutter style={{position: 'absolute', top: `${100*comic.captionY}%`,
    transform: 'translateY(-50%)', width: '100%', height: '3.2%', background: palette.paper,
    borderBlock: `${5*unit}px solid ${palette.ink}`}}/>;
}

function ComicPaper({comic, palette, unit}) {
  // Two offset rows make a diagonal print screen. Keep it fixed in paper space.
  const pitch = 8 * unit;
  const dot = `radial-gradient(circle, ${palette.ink}dc ${1.15*unit}px, transparent ${1.65*unit}px)`;
  return <div aria-hidden style={{position: 'absolute', inset: 0, pointerEvents: 'none'}}>
    <div style={{position: 'absolute', inset: 0, backgroundImage: `${dot}, ${dot}`,
      backgroundSize: `${pitch}px ${pitch}px`, backgroundPosition: `0 0, ${pitch/2}px ${pitch/2}px`,
      maskImage: 'linear-gradient(#000, #0006 41%, #000b 66%, #0004 85%, #0009)'}}/>
    {comic.split && <ComicGutter {...{comic, palette, unit}}/>}
  </div>;
}

function Text({children, size, style}) {
  return <div data-layout-text style={{fontSize: size, lineHeight: 1.28, overflowWrap: 'anywhere', ...style}}>{children}</div>;
}

function Window({label, colors, unit, children, study = false}) {
  const {paper, dashboard, panel, panelInk, border, palette, radius} = colors;
  return <div style={{display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0, height: '100%',
    background: panel, color: panelInk, border: `${paper ? 3 : 2}px solid ${border}`,
    borderRadius: radius * unit, boxShadow: paper ? `${4 * unit}px ${6 * unit}px ${palette.ink}45` : undefined,
    overflow: 'hidden'}}>
    {(label || study) && <div style={{display: 'flex', alignItems: 'center', gap: 10 * unit,
      minHeight: 46 * unit, padding: `${6 * unit}px ${18 * unit}px`, borderBottom: `1px solid ${border}`,
      background: dashboard ? 'transparent' : `${palette.metal}24`}}>
      {paper && ['#d67058', palette.accent, '#83a885'].map(color => <i key={color} aria-hidden
        style={{width: 10 * unit, height: 10 * unit, borderRadius: '50%', background: color}}/>)}
      {label && <Text size={22 * unit} style={{fontWeight: 700, flex: 1}}>{label}</Text>}
      {study && <Text size={17 * unit} style={{marginLeft: 'auto', color: dashboard ? palette.accent : palette.ink,
        background: dashboard ? `${palette.accent}19` : `${palette.accent}44`,
        borderRadius: 5, padding: '2px 8px', whiteSpace: 'nowrap'}}>示意</Text>}
    </div>}
    {children}
  </div>;
}

function BeatText({beat, unit, colors, focus, compact = false}) {
  const large = beat.value.length <= 12 ? 61 : beat.value.length <= 26 ? 49 : 37;
  return <div style={{minWidth: 0, display: 'grid', gap: (compact ? 9 : 20) * unit}}>
    <Text size={(compact ? 21 : 26) * unit} style={{fontWeight: 650,
      color: colors.dashboard && focus ? colors.palette.accent : undefined}}>{beat.label}</Text>
    <Text size={(compact ? Math.min(large, 39) : large) * unit} style={{fontWeight: 740}}>{beat.value}</Text>
  </div>;
}

function Interface({scene, beat, index, colors, unit, portrait}) {
  const start = Math.max(0, index - 1);
  const tabs = scene.beats.slice(0, index + 1);
  const tabsStyle = {display: 'flex', flexDirection: portrait ? 'row' : 'column',
    gap: 10 * unit, padding: 18 * unit, background: `${colors.palette.metal}1b`,
    borderBottom: portrait ? `1px solid ${colors.border}` : undefined};
  return <Window label={colors.paper ? null : scene.title} study colors={colors} unit={unit}>
    <div style={{display: 'grid', gridTemplateColumns: portrait || tabs.length === 1 ? '1fr' : 'minmax(0, 1fr) minmax(0, 2.6fr)',
      gridTemplateRows: portrait && tabs.length > 1 ? 'auto 1fr' : '1fr', minHeight: 0, flex: 1}}>
      {tabs.length > 1 && <div style={tabsStyle}>
        {tabs.slice(portrait ? start : 0).map((item, i, visible) => <Text key={item.cue} size={22 * unit}
          style={{flex: portrait ? 1 : undefined, padding: `${8 * unit}px ${12 * unit}px`, borderRadius: 5,
            background: i === visible.length - 1 ? `${colors.palette.accent}40` : 'transparent'}}>{item.label}</Text>)}
      </div>}
      <div style={{display: 'grid', alignContent: 'center', padding: `${24 * unit}px ${54 * unit}px`}}>
        <BeatText beat={beat} unit={unit} colors={colors} focus/>
      </div>
    </div>
  </Window>;
}

function Related({scene, index, slot, colors, unit, portrait, flow, motion}) {
  const total = scene.beats.length;
  const perRow = flow && !portrait ? total : Math.min(2, total);
  const paired = colors.dashboard && !portrait && !flow && total === 2;
  const grid = {display: 'grid', gridTemplateColumns: `repeat(${perRow},minmax(0,1fr))`,
    gridAutoRows: 'minmax(0,1fr)', gap: (paired ? 104 : flow ? 32 : 22) * unit,
    position: 'relative', height: paired ? '69%' : '100%', marginTop: paired ? '4%' : undefined};
  return <div style={grid}>
    {scene.beats.map((beat, i) => {
      if (motion !== 'highlight' && i > index) return <div key={beat.cue}/>;
      const current = index === i;
      const highlight = paired && i === 1 ? colors.palette.secondaryAccent || colors.palette.accent : colors.palette.accent;
      return <div key={beat.cue} style={{position: 'relative', minWidth: 0,
        opacity: current ? .84 + .16 * slot : i > index ? .37 : 1}}>
        <div style={{height: '100%', background: colors.panel, color: colors.panelInk, boxSizing: 'border-box',
          border: `${colors.paper ? 3 : 2}px solid ${current ? highlight : colors.border}`,
          borderTopWidth: (current ? 4 : 2) * unit, borderRadius: colors.radius * unit,
          padding: `${20 * unit}px ${(paired ? 44 : 24) * unit}px`,
          boxShadow: colors.paper ? `${4 * unit}px ${6 * unit}px ${colors.palette.ink}45` : undefined,
          display: 'grid', alignContent: 'center'}}>
          <BeatText beat={beat} unit={unit} colors={colors} focus={current} compact={perRow > 1}/>
        </div>
        {flow && i % perRow !== perRow - 1 && i < total - 1 && (i < index || motion === 'highlight') &&
          <span aria-hidden style={{position: 'absolute', top: '50%', right: -29 * unit,
            transform: 'translateY(-50%)', color: colors.palette.accent, fontSize: 26 * unit}}>→</span>}
      </div>;
    })}
    {paired && <div aria-hidden style={{position: 'absolute', left: '50%', top: '50%',
      transform: 'translate(-50%, -50%)', width: 58 * unit, height: 58 * unit, display: 'grid', placeItems: 'center',
      border: `2px solid ${colors.border}`, borderRadius: '50%', color: colors.foreground,
      fontSize: 30 * unit}}>↔</div>}
  </div>;
}

function Evidence({scene, beat, asset, frame, assetBase, audit, fps, unit, colors, portrait}) {
  const src = assetBase ? assetBase + asset.file : staticFile(asset.file);
  const [x, y, width, height] = beat.rect;
  const left = (x + width / 2) * 100;
  const top = (y + height / 2) * 100;
  const zoom = Math.min(portrait ? 2.9 : 2.2, Math.max(1, .74 / Math.max(width, height)));
  const media = {display: 'block', width: '100%', height: '100%'};
  const trim = asset.kind === 'video' ? Math.min(asset.frames - 1, Math.round(scene.trim * fps)) : 0;
  const image = audit ? <img src={src} alt="" style={media}/> : <Img src={src} style={media}/>;
  return <Window label={beat.label} colors={colors} unit={unit}>
    <div style={{minHeight: 0, flex: 1, display: 'grid', placeItems: 'center', overflow: 'hidden'}}>
      <div style={{position: 'relative', maxWidth: '100%', maxHeight: '100%',
        width: `min(100%, ${asset.width / asset.height * 100}cqh)`,
        aspectRatio: asset.width / asset.height, transform: `scale(${zoom})`, transformOrigin: `${left}% ${top}%`}}>
        {asset.kind === 'image' ? image : audit ? <video src={src} style={media} muted/> :
          <Sequence from={scene.start} durationInFrames={scene.end - scene.start} layout="none">
            <Freeze frame={asset.frames - trim - 1} active={frame - scene.start >= asset.frames - trim}>
              <OffthreadVideo src={src} trimBefore={trim} muted style={media}/>
            </Freeze>
          </Sequence>}
        <div aria-hidden style={{position: 'absolute', left: `${x * 100}%`, top: `${y * 100}%`,
          width: `${width * 100}%`, height: `${height * 100}%`, boxSizing: 'border-box',
          outline: `${3 * unit}px solid ${colors.palette.accent}`, borderRadius: 3}}/>
      </div>
    </div>
  </Window>;
}

const stage = {position: 'absolute', inset: 0, overflow: 'hidden'};

export function ReplicaPicture(props) {
  const {project, scene, frame, audit} = props;
  const version = project.referenceRender.version;
  if (version != null && ![1, 2, 3].includes(version)) throw new Error(`不支持的参考渲染版本 ${version}`);
  const slide = version === 3 && slideAt(project, scene, frame);
  if (!slide) return <ReplicaScene {...props}/>;
  // The prior pose belongs to the last frame before the edit, including the
  // local time inside any embedded videos. Never start those videos over.
  const last = slide.previous.end - 1;
  const outgoing = <ReplicaScene {...props} scene={slide.previous} frame={last}/>;
  return <>
    <div data-slide="out" style={{...stage, transform: slide.outgoing}}>
      {audit ? outgoing : <Freeze frame={last}>{outgoing}</Freeze>}
    </div>
    <div data-slide="in" style={{...stage, transform: slide.incoming}}>
      <ReplicaScene {...props}/>
    </div>
  </>;
}

function ReplicaScene({project, scene, frame, assetBase, audit, contentStyle, pulse}) {
  const {motion, theme, version} = project.referenceRender;
  const directed = version === 3;
  const settings = directed ? scene.direction : project.referenceRender;
  if (directed && !settings?.family) throw new Error('镜头缺少逐镜画面指令');
  const {family} = settings;
  const comic = directed ? (family === 'halftone-comic' ? settings : null) : settings.comic;
  const colors = design(project, family);
  const portrait = project.height > project.width;
  const unit = Math.min(project.width, project.height) / 1080;
  const index = Math.max(0, scene.beats.findLastIndex(beat => frame >= beat.frame));
  const beat = scene.beats[index];
  const slot = motion === 'cut' ? 1 : interpolate(frame, [beat.frame, beat.frame + 10], [0, 1],
    {...clamp, easing: Easing.out(Easing.cubic)});
  const fullFrame = frame + (project.audioStart || 0);
  const progress = (fullFrame + 1) / (project.totalFrames || project.frames);
  const layout = scene.layout;
  const isEvidence = scene.shotType === 'evidence';
  const fullInterface = colors.screen && (isEvidence || layout === 'interface' || layout === 'document');
  const titleSize = (scene.title?.length > 18 ? 44 : 56) * unit;
  const subtitleArea = theme.captionStyle?.position === 'mid-lower' ? '17%' : '12%';
  const contentBottom = colors.paper ? '21%' : subtitleArea;
  const style = {position: 'absolute', inset: 0, background: colors.background, color: colors.foreground,
    fontFamily: colors.font, boxSizing: 'border-box'};
  if (directed || (!isEvidence && version === 2)) {
    const visual = scene.replicaVisuals?.[index];
    const timing = visual && beatTiming(project, scene, index);
    const scale = 960 / Math.max(project.width, project.height);
    const viewBox = `0 0 ${Math.round(project.width * scale)} ${Math.round(project.height * scale)}`;
    const collage = family === 'engraving-collage';
    const seconds = visual && (frame - timing.start) / project.fps;
    const archive = collage && visual?.shots;
    const grain = directed && !isEvidence && Number.isFinite(theme.paperGrain)
      ? theme.paperGrain : (collage || comic) ? .72 : 0;
    const media = {frame, assets: project.assets, assetBase, audit, timing: isEvidence ? scene : timing};
    const artwork = isEvidence ? <svg viewBox={viewBox} width="100%" height="100%">
      <AssetPart media={media} graphic={audit ? 'evidence' : undefined} highlight={beat} accent={colors.palette.accent}
        part={['asset', 0, 0, Math.round(project.width * scale), Math.round(project.height * scale), scene.assetId,
          Math.round((scene.trim || 0) * project.fps)]}/>
    </svg> : archive ? <Archive shots={archive} progress={motionProgress(timing, frame)}
      seconds={(frame-scene.start)/project.fps} audit={audit}/> : visual && <DesignedScene scene={visual} progress={motionProgress(timing, frame)}
      media={directed ? media : undefined} seconds={seconds} duration={(timing.end - timing.start) / project.fps}
      viewBox={viewBox} inspectGraphics={audit} glow={pulse ? `drop-shadow(0 0 ${8 * pulse}px ${colors.palette.accent})` : undefined}/>;
    const pose = directed && cameraPose(scene, frame);
    const content = directed ? <div data-camera style={{...stage, transformOrigin: '0 0',
      transform: `translate(${-100 * pose.x}%, ${-100 * pose.y}%) scale(${pose.scale})`}}>{artwork}</div> : artwork;
    return <div data-reference-family={family} data-reference-layout={layout} style={{...style,
      ...(directed && {overflow: 'hidden'}), ...(grain > 0 && {isolation:'isolate'})}}>
      {collage && !archive && theme.mode !== 'dark' && <PaperBackdrop palette={colors.palette} variant={index + (scene.offset || 0)%4}/>}
      {comic && <ComicPaper comic={directed ? {...comic, split: false} : comic} palette={colors.palette} unit={unit}/>}
      {!comic && colors.texture && <div aria-hidden style={{position: 'absolute', inset: 0, backgroundImage: colors.texture,
        backgroundSize: `${20 * unit}px ${20 * unit}px`}}/>}
      {contentStyle ? <div data-joint-content style={{position: 'absolute', inset: 0, ...contentStyle}}>
        {content}
      </div> : content}
      {directed && settings.split && <ComicGutter comic={settings} palette={colors.palette} unit={unit}/>}
      {grain > 0 && <PaperGrain opacity={grain}/>}
    </div>;
  }
  return <div data-reference-family={project.referenceRender.family} data-reference-layout={layout} style={style}>
    {colors.texture && <div aria-hidden style={{position: 'absolute', inset: 0, backgroundImage: colors.texture,
      backgroundSize: `${20 * unit}px ${20 * unit}px`}}/>}
    {colors.dashboard && <div aria-hidden style={{position: 'absolute', top: '4%', left: '5%', right: '5%',
      background: `${colors.palette.accent}25`, height: 2 * unit}}>
      <div style={{width: `${100 * progress}%`, height: '100%', background: colors.palette.accent}}/>
    </div>}
    {colors.paper ? <div style={{position: 'absolute', top: '8.6%', left: '6%', maxWidth: '84%',
      display: 'flex', alignItems: 'center', gap: 13 * unit, color: colors.panelInk,
      background: colors.panel, border: `3px solid ${colors.border}`, borderRadius: 16 * unit,
      padding: `${8 * unit}px ${20 * unit}px`, boxShadow: `3px 4px ${colors.palette.ink}40`}}>
      {['#d67058', colors.palette.accent, '#83a885'].map(color => <i aria-hidden key={color}
        style={{width: 12 * unit, height: 12 * unit, border: '1px solid currentColor', borderRadius: '50%', background: color}}/>)}
      <Text size={37 * unit} style={{fontWeight: 750}}>{scene.title}</Text>
    </div> : !fullInterface && layout !== 'emphasis' && <div style={{position: 'absolute', top: '8%', left: '7%', right: '7%',
      textAlign: theme.typography?.titleAlign || 'left', fontWeight: theme.typography?.titleWeight || 750}}>
      <Text size={titleSize}>{scene.title}</Text>
    </div>}
    <div style={{position: 'absolute', top: colors.paper ? '20%' : fullInterface ? '4%' : layout === 'emphasis' ? '12%' : '23%',
      left: fullInterface ? '4%' : '7%', right: fullInterface ? '4%' : '7%',
      bottom: contentBottom, containerType: 'size'}}>
      {isEvidence ? <Evidence {...{scene, beat, frame, assetBase, audit, unit, colors, portrait}}
        asset={project.assets[scene.assetId]} fps={project.fps}/> :
        layout === 'interface' ? <Interface {...{scene, beat, index, colors, unit, portrait}}/> :
        layout === 'comparison' || layout === 'flow' ? <Related {...{scene, index, slot, colors, unit, portrait, motion}}
          flow={layout === 'flow'}/> :
        layout === 'emphasis' ? <div style={{height: '100%', display: 'grid', alignContent: 'center',
          textAlign: 'center', gap: 20 * unit, fontWeight: 800}}>
          <Text size={titleSize * .72}>{scene.title}</Text>
          <Text size={(beat.value.length > 20 ? 75 : 99) * unit}
            style={{color: colors.palette.accent, transform: `translateY(${(1 - slot) * 8}px)`}}>{beat.value}</Text>
        </div> :
        <Window label={fullInterface ? scene.title : null} colors={colors} unit={unit}>
          <div style={{display: 'grid', flex: 1, alignContent: 'center', gap: 12 * unit,
            padding: `${26 * unit}px ${50 * unit}px`}}>
            <div style={{borderLeft: `${5 * unit}px solid ${colors.palette.accent}`, paddingLeft: 24 * unit}}>
              <BeatText beat={beat} colors={colors} unit={unit} focus/>
            </div>
            {index > 0 && <Text size={24 * unit} style={{padding: `${7 * unit}px ${20 * unit}px`,
              background: `${colors.palette.accent}29`, justifySelf: 'start'}}>{scene.beats[index - 1].value}</Text>}
          </div>
        </Window>}
    </div>
  </div>;
}

export function ReplicaCaption({project, scene, cue, frame}) {
  const {theme, version} = project.referenceRender;
  const settings = version === 3 ? scene.direction : project.referenceRender;
  const {family} = settings;
  const comic = version === 3 ? family === 'halftone-comic' : settings.comic;
  const center = version === 3 ? settings.captionY : comic?.captionY;
  const cap = theme.captionStyle || {};
  const unit = Math.min(project.width, project.height) / 1080;
  const outline = cap.variant === 'outline';
  const paper = family === 'paper-workbench';
  const collage = family === 'engraving-collage';
  const theatrical = collage && theme.mode === 'dark';
  const fg = cap.fg || theme.palette.paper;
  const edge = paper ? theme.palette.paper : theme.palette.ink;
  const position = Number.isFinite(center) ? {top: `${center * 100}%`, transform: 'translateY(-50%)'} :
    {bottom: project.productionMode === 'live_host' ? '13%' : cap.position === 'mid-lower' ? '12%' : paper ? '10%' : collage ? '8%' : '4.5%'};
  if (version === 3) {
    // A rounded cut can leave the outgoing cue on screen for one frame.
    const cut = (scene.start + (project.previewStartFrame ?? project.audioStart ?? 0)) / project.fps;
    if (cue.start < cut && (cue.end - cut) * project.fps <= 1) return null;
  }
  if (version >= 2 && captionInArtwork(project, scene, frame, cue.text)) return null;
  const accent = cap.accent || theme.palette.accent;
  const keyword = version >= 2 && accent ? emphasis(cue.text, scene) : '';
  const at = cue.text.indexOf(keyword);
  const content = keyword ? <>{cue.text.slice(0, at)}<span style={{color: accent}}>{keyword}</span>{cue.text.slice(at + keyword.length)}</> : cue.text;
  if (version >= 2 && outline && !comic) {
    const length = Array.from(cue.text).reduce((n, c) => n + (/[a-z0-9 .-]/.test(c) ? .64 : 1), 0);
    const size = Math.min(82 * unit, project.height * .061, project.width * .86 / (length * .74));
    return <div style={{position: 'absolute', ...position, left: 0, right: 0, display: 'flex', justifyContent: 'center'}}>
      <span data-layout-caption style={{flex: 'none', whiteSpace: 'nowrap', fontSize: size, lineHeight: 1.16,
        fontFamily: paper ? paperFont : fonts[theme.typography?.titleFont] || fonts.sans,
        fontWeight: 900, color: fg, transform: 'skewX(-7deg) scaleX(.74)',
        WebkitTextStroke: `${size * .16}px ${cap.bg || edge}`, paintOrder: 'stroke fill',
        filter: `drop-shadow(0 ${size * .05}px ${size * .055}px #0009)`}}>{content}</span>
    </div>;
  }
  return <div style={{position: 'absolute', left: '8%', right: '8%',
    ...position, fontSize: (paper ? 44 : comic ? 47 : 42) * unit, lineHeight: 1.2, textAlign: 'center',
    fontWeight: paper ? 700 : 740, fontFamily: paper ? paperFont : collage ? fonts.serif : fonts.sans, color: fg}}>
        <span data-layout-caption style={{padding: comic ? `${12*unit}px ${22*unit}px` : `3px ${12 * unit}px`,
      ...(comic && {display: 'inline-block', textWrap: 'balance', lineHeight: 1.3}),
      textShadow: theatrical ? '0 2px 6px #000, 0 0 16px #000' : undefined,
      background: outline || theatrical ? 'none' : `${cap.bg || theme.palette.ink}${cap.variant === 'minimal' ? 'b8' : comic ? 'ee' : ''}`,
      borderRadius: collage ? 0 : comic ? 15*unit : cap.variant === 'pill' ? 999 : 5, boxDecorationBreak: 'clone', WebkitBoxDecorationBreak: 'clone',
      WebkitTextStroke: outline ? `${5 * unit}px ${edge}` : undefined,
      paintOrder: 'stroke fill'}}>{content}</span>
  </div>;
}
