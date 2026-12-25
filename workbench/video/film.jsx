import React from 'react';
import {AbsoluteFill, Audio, interpolate, useCurrentFrame} from 'remotion';
import {DesignedScene} from './design';
import {CommercialCaption, CommercialPicture} from './commercial';
import {ExplainerCaption, ExplainerPicture} from './explainer';
import {ReplicaCaption, ReplicaPicture} from './replica';
import {contentGeometry} from './host-layout.mjs';
import {LiveCaption, LiveEvidence, LiveHost, programStart} from './live-host';
import {gesturePulse} from './host-effects';

const theme = {paper: '#f1ead7', ink: '#262a24', cream: '#fffaf0', green: '#b7c6a1', rust: '#bb5841', yellow: '#ecd582'};
const clamp = {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'};
const variants = {
  source: {caption: '文章线索', slots: [[184, 595, 700, 360, -5]]},
  compare: {caption: '前后对照', slots: [[124, 591, 640, 248, -5], [345, 940, 609, 248, 4]]},
  flow: {caption: '过程拆解', slots: [[124, 572, 660, 180, -4], [193, 823, 660, 180, 3], [262, 1074, 660, 180, -2]]},
  point: {caption: '核心观点', slots: [[152, 685, 770, 365, -4]]},
  close: {caption: '结论', slots: [[188, 661, 700, 372, 4]]},
};

function Paper({x, y, width, height, angle, progress, fill, text}) {
  return <div style={{
    position: 'absolute', left: x, top: y, width, height, border: '3px solid #363930', borderRadius: 10,
    background: fill, boxShadow: '12px 16px #695c3c2b', display: 'grid', placeItems: 'center',
    padding: '40px 46px', textAlign: 'center', fontSize: text.length > 8 ? 54 : 66, lineHeight: 1.22,
    fontWeight: 650, overflowWrap: 'anywhere', opacity: progress,
    transform: `translateY(${110 * (1 - progress)}px) rotate(${angle * progress}deg)`,
  }}><span data-layout-text>{text}</span></div>;
}

function Artwork({scene, frame}) {
  const {caption, slots} = variants[scene.kind];
  const local = frame - scene.start;
  const sweep = interpolate(local, [0, 20], [0, 1], clamp);
  const spacing = Math.min(9, Math.floor((scene.end - scene.start) / 7));
  return <>
    <div style={{position: 'absolute', top: 172, left: 120, right: 120}}>
      <div data-layout-text style={{fontSize: 34, color: theme.rust, marginBottom: 33, fontWeight: 700}}>{caption}</div>
      <div data-layout-text style={{fontSize: 77, fontWeight: 800, lineHeight: 1.16, overflowWrap: 'anywhere'}}>{scene.title}</div>
      <div style={{height: 8, width: 228 * sweep, background: theme.rust, marginTop: 28, borderRadius: 10, transform: 'rotate(-2deg)'}} />
    </div>
    <svg aria-hidden viewBox="0 0 1080 1500" width={1080} height={1080} style={{position: 'absolute', inset: 0}}>
      {scene.kind === 'compare' && <path d="M 320 840 C 325 934 430 921 477 961 M 439 945 L 477 961 L 439 973" fill="none" stroke={theme.rust} strokeWidth="8" strokeLinecap="round"/>}
      {scene.kind === 'flow' && <path d="M 560 722 L 570 823 M 630 975 L 639 1082" fill="none" stroke={theme.rust} strokeWidth="8" strokeDasharray="12 12"/>}
      {(scene.kind === 'point' || scene.kind === 'close') && <ellipse cx="538" cy="899" rx="430" ry="272" fill="none" stroke={theme.rust} strokeWidth="6" strokeDasharray="19 15" opacity={sweep * .7}/>}
    </svg>
    {slots.map(([x, y, width, height, angle], index) => {
      const delay = index * spacing;
      const step = interpolate(local, [delay, delay + 17], [.25, 1], clamp);
      return <Paper key={index} {...{x, y, width, height, angle}} progress={step}
        fill={[scene.kind === 'source' ? theme.cream : theme.yellow, theme.green, theme.cream][index]} text={scene.labels[index]} />;
    })}
  </>;
}

export function Film({project, narrationUrl, assetBase, hostUrl, pictureFrames}) {
  const index = useCurrentFrame();
  const frame = pictureFrames ? pictureFrames[index] : index;
  return <FilmFrame {...{project, narrationUrl, assetBase, hostUrl, frame}}/>;
}

export function FilmFrame({project, narrationUrl, assetBase, hostUrl, frame, audit = false, hostBox}) {
  const active = project.scenes.find(scene => frame >= scene.start && frame < scene.end) ?? project.scenes.at(-1);
  const offset = programStart(project);
  const time = (frame + offset) / project.fps;
  const cue = project.captions.find(cue => time >= cue.start && time < cue.end);
  const palette = project.palette;
  const replica = Boolean(project.referenceRender);
  const cinematicExplainer = project.explainerCinemaVersion === 1;
  const live = project.productionMode === 'live_host';
  const events = project.hostEvents || [];
  const view = live ? contentGeometry(events, frame + offset) : null;
  const pulse = live ? gesturePulse(project, frame + offset) : 0;
  const background = active?.shotType === 'evidence' ? '#171d1c' :
    project.referenceRender?.theme?.palette?.bg ?? project.art?.palette?.bg ?? '#e9eee6';
  const commercial = (project.cinemaVersion === 1 || cinematicExplainer) && active?.cinema?.length > 0;
  const explainer = project.scenario?.id === 'ai-explainer' || live;
  const contentStyle = live ? {transformOrigin: '0 0', overflow: 'hidden',
    transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`} : null;
  const directed = project.referenceRender?.version === 3;
  const fixedBackdrop = live && project.jointComposition && (directed ||
    (project.referenceRender?.version === 2 && active?.shotType === 'mechanism'));
  const legacyEvidence = !replica || (project.jointComposition && [1, 2].includes(project.referenceRender.version));
  const visual = live && active?.shotType === 'evidence' && legacyEvidence ?
    <LiveEvidence {...{project, scene: active, frame, assetBase, audit, pulse}}/> :
    replica && active ? <ReplicaPicture {...{project, scene: active, frame, assetBase, audit, pulse}}
      contentStyle={fixedBackdrop ? contentStyle : null}/> :
    commercial ? <CommercialPicture art={project.art} scene={active} frame={frame} explain={cinematicExplainer} referenceTheme={project.referenceTheme} measureHost={live && audit}/> :
    explainer && (!live || cinematicExplainer) &&
      (active?.shotType === 'mechanism' || active?.shotType === 'evidence') ?
      <ExplainerPicture {...{project, scene: active, frame, assetBase, audit}}/> :
      !project.scenario && !live && active &&
        (active.layers ? <DesignedScene scene={active} frame={frame}
          viewBox={project.width && project.height ? `0 0 ${project.width/2} ${project.height/2}` : undefined}/> : <Artwork scene={active} frame={frame}/>);
  return <AbsoluteFill style={{backgroundColor: palette?.bg ?? theme.paper, color: palette?.ink ?? theme.ink,
    backgroundImage: palette ? undefined : 'radial-gradient(#77684e42 1px, transparent 1px)', backgroundSize: '31px 31px',
    fontFamily: '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", sans-serif', overflow: 'hidden'}}>
    {live && !fixedBackdrop ? <AbsoluteFill style={{backgroundColor: background}}>
      <AbsoluteFill data-joint-content style={contentStyle}>
        {visual}
      </AbsoluteFill>
    </AbsoluteFill> : visual}
    {live && <LiveHost {...{project, frame, hostUrl, audit, hostBox}}/>}
    {cue && (replica ? <ReplicaCaption cue={cue} project={project} scene={active} frame={frame}/> : live ? <LiveCaption cue={cue}/> :
      commercial || cinematicExplainer ? <CommercialCaption cue={cue} referenceTheme={project.referenceTheme}/> : explainer ? <ExplainerCaption cue={cue} theme={project.referenceTheme}/> : <div style={{position: 'absolute', left: 90, right: 90, bottom: 150,
      textAlign: 'center', fontSize: 50, lineHeight: 1.35, fontWeight: 650}}>
      <span data-layout-caption style={{background: palette?.caption ?? '#fffaf1', padding: '10px 20px', borderRadius: 7, boxDecorationBreak: 'clone'}}>{cue.text}</span>
    </div>)}
    {narrationUrl && <Audio src={narrationUrl} trimBefore={offset || undefined}/>}
  </AbsoluteFill>;
}
