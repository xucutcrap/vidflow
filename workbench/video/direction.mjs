// V3 separates the scene clock (camera, shot boundaries) from the beat
// clock (acting and media). Both clocks use local, half-open frame ranges.
const ease = t => t * t * (3 - 2 * t);
const identity = [.5, .5, 1];

export function cameraPose(scene, frame) {
  const camera = scene.direction?.camera;
  const from = camera?.start ?? identity;
  const to = camera?.end ?? from;
  const t = ease(Math.max(0, Math.min(1, (frame - scene.start) / Math.max(1, scene.end - scene.start - 1))));
  const [x, y, scale] = from.map((n, i) => n + (to[i] - n) * t);
  // Only show the supplied canvas. A moving centre at 1x has no overscan.
  const shift = n => Math.min(scale - 1, Math.max(0, n * scale - .5));
  return {x: shift(x), y: shift(y), scale};
}

export function slideAt(project, scene, frame) {
  const type = scene.direction?.transition;
  if (type !== 'pan-up' && type !== 'pan-left') return null;
  const previous = project.scenes[project.scenes.indexOf(scene) - 1];
  if (!previous || previous.end !== scene.start) return null;
  const length = Math.min(Math.round(project.fps * .35), Math.floor((scene.end - scene.start) / 3));
  const count = frame - scene.start + 1;
  if (count < 1 || count >= length) return null;
  const shift = value => type === 'pan-up' ? `translateY(${100 * value}%)` : `translateX(${100 * value}%)`;
  const t = ease(count / length);
  return {previous, outgoing: shift(-t), incoming: shift(1 - t)};
}

export function mediaRect(asset, [x, y, w, h]) {
  const fit = Math.min(w / asset.width, h / asset.height);
  const width = fit * asset.width, height = fit * asset.height;
  return {x: x + (w - width) / 2, y: y + (h - height) / 2, width, height};
}

export function currentReplica(timeline) {
  const version = timeline?.referenceRender?.version;
  return [2, 3].includes(version) && timeline.scenes?.length > 0 &&
    timeline.scenes.every(scene => (version === 2 || scene.direction?.family) &&
      (scene.shotType === 'evidence' ||
        (scene.replicaVisuals?.length > 0 && scene.replicaVisuals.length === scene.beats?.length)));
}
