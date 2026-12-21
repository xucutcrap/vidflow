import {beatTiming, motionProgress} from './video/beat-motion.mjs';
import {layerPose} from './video/layer-pose.mjs';

// Only the v2 non-live SVG renderer is a pure function of the active artwork,
// layer poses and caption. Never fold footage, transitions or WebGL frames.
export function pictureRuns(project) {
  // The articulated cutouts have their own clock, independent of layer poses.
  if (project.referenceRender?.family === 'engraving-collage') return null;
  if (project.productionMode === 'live_host' || project.referenceRender?.version !== 2 ||
      !project.scenes.every(s => s.shotType === 'mechanism' && s.replicaVisuals?.length === s.beats.length)) return null;
  const starts = [];
  let lastVisual, lastCaption, lastPose;
  for (let frame = 0; frame < project.frames; frame++) {
    const scene = project.scenes.find(s => s.start <= frame && frame < s.end);
    if (!scene) return null;
    const index = Math.max(0, scene.beats.findLastIndex(b => frame >= b.frame));
    const visual = scene.replicaVisuals[index];
    const progress = motionProgress(beatTiming(project, scene, index), frame);
    const pose = JSON.stringify(visual.layers.map(layer => layerPose(layer.keys, progress)));
    const time = (frame + (project.previewStartFrame ?? project.audioStart ?? 0)) / project.fps;
    const caption = project.captions.find(c => time >= c.start && time < c.end);
    if (lastVisual !== visual || lastCaption !== caption || lastPose !== pose) starts.push(frame);
    lastVisual = visual;
    lastCaption = caption;
    lastPose = pose;
  }
  return starts;
}
