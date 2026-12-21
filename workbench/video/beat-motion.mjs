import {hostGeometry} from './host-layout.mjs';

// A repeated final pose is common in generated graphics. Keep short reading
// pauses and beats with live footage intact. Only stretch the authored motion
// inside its own beat, never the recording, captions or next cue.
export function beatTiming(project, scene, index) {
  const start = index ? scene.beats[index].frame : scene.start;
  const end = scene.beats[index + 1]?.frame ?? scene.end;
  const span = end - start - 1;
  const timing = {start, end};
  // Directed scenes have their own holds and may synchronize actions with
  // real media. Retiming one clock would break contact or advance the result.
  if (project.referenceRender?.version === 3 || project.productionMode !== 'live_host' || span < project.fps / 2) return timing;
  const offset = project.previewStartFrame ?? project.audioStart ?? 0;
  if (hostGeometry(project.hostEvents || [], end - 1 + offset).opacity > 0) return timing;

  let last = 0;
  for (const {keys} of scene.replicaVisuals[index].layers) {
    for (let i = 1; i < keys.length; i++) {
      const a = keys[i - 1], b = keys[i];
      if ((a[5] || b[5]) && b.some((value, j) => j > 0 && value !== a[j])) {
        last = Math.max(last, b[0]);
      }
    }
  }
  const hold = span - Math.ceil(last * span);
  if (!last || hold < project.fps / 2) return timing;
  const settle = Math.max(1, Math.round(project.fps * .1));
  return {...timing, last, hold, settle};
}

export function motionProgress({start, end, last, settle}, frame) {
  const span = Math.max(1, end - start - 1);
  const local = frame - start;
  if (!last) return local / span;
  // All layers share one clock so their relative poses remain synchronized.
  const moving = span - settle;
  if (local < moving) return last * local / moving;
  return last + (1 - last) * (local - moving) / settle;
}
