export const hostPositions = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
export const hostFramingVersion = 2;
export const hostZoomLimits = [.4, 3];
export const hostSizeLimits = [.10, .60];
export const defaultHostCrop = {x: .5, y: .43, zoom: .85};
const defaultState = {mode: 'hidden', position: 'top-left', size: .24};
const ease = t => t * t * (3 - 2 * t);
const limit = (value, low, high) => Math.min(high, Math.max(low, value));
const mix = (start, end, progress) => start + (end - start) * progress;

export function editableHostCrop(crop, recommended = defaultHostCrop) {
  if (crop?.x === .5 && crop.y === .35 && crop.zoom === undefined) return recommended;
  return {...recommended, ...crop};
}

export function hostTarget(state, width, height) {
  const split = state.composition === 'split';
  const featured = split || state.composition === 'presenter';
  const side = Math.min(height, width * limit(state.size ?? (split ? .54 : featured ? .48 : .24), ...hostSizeLimits));
  const span = split ? width : side;
  const crop = {...defaultHostCrop, ...state.crop};
  const position = state.position ?? defaultState.position;
  const x = state.placement ? state.placement.x * width :
    featured ? (width - span) / 2 : position.endsWith('left') ? 72 : width - side - 100;
  const y = state.placement ? state.placement.y * height :
    split ? 0 : featured ? 58 : position.startsWith('top') ? 154 : height - 152 - side;
  return {x: limit(x, 0, width - span), y: limit(y, 0, height - side),
    width: span, height: side, radius: split || state.cutout ? 0 : side / 2,
    opacity: 1, cx: crop.x, cy: crop.y, zoom: crop.zoom,
    faceBounds: state.faceBounds ?? (state.autoCrop ? [0, 0, 1, 1] : null), cutout: Boolean(state.cutout)};
}

export function hostPlacement(box, dx, dy, width, height, resize = false) {
  // The handle sits on the lower-right diagonal. Resize around the circle's center.
  const maxSide = Math.min(height, width * hostSizeLimits[1]);
  const diagonal = box.radius === 0 ? 1 : Math.SQRT2;
  const side = resize ? limit(box.width + (dx + dy) * diagonal, width * hostSizeLimits[0], maxSide) : box.width;
  const x = resize ? box.x + (box.width - side) / 2 : box.x + dx;
  const y = resize ? box.y + (box.height - side) / 2 : box.y + dy;
  return {placement: {x: limit(x, 0, width - side) / width, y: limit(y, 0, height - side) / height},
    size: side / width};
}

function faded(box, composition) {
  // Let the layout solver cut if the fade overlaps artwork. Sliding a
  // visible presenter through the top edge cuts through their face.
  if (composition === 'presenter' || composition === 'split') {
    return {...box, opacity: 0};
  }
  return {...box, x: box.x + box.width * .07, y: box.y + box.height * .07,
    width: box.width * .86, height: box.height * .86, radius: box.radius * .86, opacity: 0};
}

export function hostGeometry(events, frame, width = 1080, height = 1920) {
  const index = events.findLastIndex(event => event.frame <= frame);
  const current = events[index] || defaultState;
  const prior = events[index - 1] || defaultState;
  const duration = current.durationFrames || 0;
  const visible = current.mode === 'pip';
  const wasVisible = prior.mode === 'pip';
  const target = visible ? hostTarget(current, width, height) : faded(hostTarget(prior, width, height), prior.composition);
  if (!duration || frame >= current.frame + duration || (!visible && !wasVisible)) return target;
  const source = wasVisible ? hostTarget(prior, width, height) : faded(target, current.composition);
  const progress = ease(limit((frame - current.frame) / duration, 0, 1));
  // A long move across foreground content hides at the source and returns at
  // the target. Never fly a visible face across the middle of a diagram.
  if (current.dip && wasVisible && visible) {
    const leaving = progress < .5;
    const endpoint = leaving ? source : target;
    const off = faded(endpoint, leaving ? prior.composition : current.composition);
    const opacity = limit((Math.abs(2 * progress - 1) - .25) / .75, 0, 1);
    return {...endpoint, y: mix(off.y, endpoint.y, opacity), opacity, animating: true};
  }
  const box = {...target, animating: true};
  for (const key of ['x', 'y', 'width', 'height', 'radius', 'opacity', 'cx', 'cy', 'zoom']) {
    box[key] = mix(source[key], target[key], progress);
  }
  box.faceBounds = source.faceBounds && target.faceBounds
    ? source.faceBounds.map((value, i) => mix(value, target.faceBounds[i], progress))
    : source.faceBounds || target.faceBounds;
  return box;
}

export function hostMediaStyle(box, media = {width: 1080, height: 1920}) {
  const aspect = media.width / media.height;
  let width = box.width * box.zoom;
  const bounds = box.faceBounds;
  if (!bounds) {
    return {position: 'absolute', width, height: width / aspect,
      left: box.width / 2 - box.cx * width, top: box.height / 2 - box.cy * width / aspect};
  }
  // Inset each side to the 45-degree point on the rounded corners.
  // Keeping the padded face inside this rectangle also protects the chin
  // during circle-to-split transitions and above the cutout's feather.
  const inset = Math.max((box.radius || 0) * (1 - Math.SQRT1_2), box.height * .08);
  const bottom = box.cutout ? box.height * .87 : box.height - inset;
  const [x0, y0, x1, y1] = bounds;
  width = Math.min(width, (box.width - 2 * inset) / (x1 - x0), (bottom - inset) * aspect / (y1 - y0));
  const height = width / aspect;
  return {position: 'absolute', width, height,
    left: limit(box.width / 2 - box.cx * width, inset - x0 * width, box.width - inset - x1 * width),
    top: limit(box.height / 2 - box.cy * height, inset - y0 * height, bottom - y1 * height)};
}

// Coordinates start in the uncropped recording. Apply exactly the same
// crop, zoom and viewport animation as the video, including sample offsets.
export function gestureAt(gesture, frame, media) {
  const {points, start, end} = gesture;
  if (frame < start || frame >= end) return null;
  const i = points.findLastIndex(p => p[0] <= frame);
  if (i < 0) return null;
  const a = points[i], b = points[i + 1] || a;
  if (b[0] - a[0] > 6 && frame !== a[0]) return null;
  const t = (frame - a[0]) / Math.max(1, b[0] - a[0]);
  return {x: media.left + mix(a[1], b[1], t) * media.width,
    y: media.top + mix(a[2], b[2], t) * media.height,
    dx: mix(a[3], b[3], t) * media.width, dy: mix(a[4], b[4], t) * media.height};
}

export function evidenceGeometry(asset, beats, frame) {
  const index = beats.findLastIndex(beat => beat.frame <= frame);
  const rect = beats[index]?.rect;
  const fit = Math.min(1080 / asset.width, 1500 / asset.height);
  function viewport(region) {
    const scale = region ? Math.max(fit, Math.min(fit * 2.4,
      972 / (region[2] * asset.width), 1000 / (region[3] * asset.height))) : fit;
    const width = asset.width * scale, height = asset.height * scale;
    const cx = region ? region[0] + region[2] / 2 : .5;
    const cy = region ? region[1] + region[3] / 2 : .5;
    return {width, height,
      x: width <= 1080 ? (1080 - width) / 2 : limit(540 - cx * width, 1080 - width, 0),
      y: height <= 1500 ? (1500 - height) / 2 + 160 : limit(750 - cy * height, 1500 - height, 0) + 160};
  }
  const from = viewport(beats[index - 1]?.rect), to = viewport(rect);
  const progress = index < 0 ? 1 : ease(limit((frame - beats[index].frame) / 10, 0, 1));
  const media = Object.fromEntries(Object.keys(to).map(key => [key, mix(from[key], to[key], progress)]));
  if (!rect) return {media, beat: null, highlight: null};
  const x = media.x + rect[0] * media.width, y = media.y + rect[1] * media.height;
  const highlight = [Math.max(0, x), Math.max(0, y),
    Math.min(1080, x + rect[2] * media.width) - Math.max(0, x),
    Math.min(1920, y + rect[3] * media.height) - Math.max(0, y)];
  return {media, beat: beats[index], highlight};
}

export function intersectsHost(box, [x, y, width, height]) {
  if (box.opacity < .05 || width <= 0 || height <= 0) return false;
  if (x >= box.x + box.width || y >= box.y + box.height || x + width <= box.x || y + height <= box.y) return false;
  const radius = box.radius;
  if (!radius) return true;
  const innerX = limit(x + width / 2, box.x + radius, box.x + box.width - radius);
  const innerY = limit(y + height / 2, box.y + radius, box.y + box.height - radius);
  const dx = innerX - limit(innerX, x, x + width), dy = innerY - limit(innerY, y, y + height);
  return dx * dx + dy * dy < radius * radius;
}

// All live projects use the 1080 × 1920 programme canvas. Transform the content
// only. Subtitles, platform controls and the recorded host stay in screen space.
const identity = {scale: 1, x: 0, y: 0};
function contentTarget(event) {
  if (event?.mode !== 'pip') return identity;
  const box = hostTarget(event, 1080, 1920);
  if (event.composition === 'presenter' || event.composition === 'split') {
    const top = box.y + box.height + 20;
    const scale = limit((1520 - top) / 1690, .46, 1);
    return {scale, x: 540 * (1 - scale), y: top};
  }
  // A small counter-movement keeps the background anchored while freeing
  // space at the edge. Old saved projects retain their original framing.
  if (!event.composition) return identity;
  return {scale: .96, x: box.x + box.width / 2 < 540 ? 43.2 : 0, y: box.y < 800 ? 44 : 0};
}

export function contentGeometry(events, frame) {
  const i = events.findLastIndex(item => item.frame <= frame);
  const current = events[i];
  const to = contentTarget(current);
  if (!current?.durationFrames || frame >= current.endFrame) return to;
  const from = contentTarget(events[i - 1]);
  const t = ease(limit((frame - current.frame) / current.durationFrames, 0, 1));
  return {x: mix(from.x, to.x, t), y: mix(from.y, to.y, t), scale: mix(from.scale, to.scale, t)};
}

export function contentRect([x, y, w, h], view) {
  return [x * view.scale + view.x, y * view.scale + view.y, w * view.scale, h * view.scale];
}

// Cover travel between measurements without joining two unrelated objects
// across a cut. Only combine matching graphic parts within the same beat.
function sweptAreas(before, after) {
  const upcoming = new Map(after.filter(area => area.part).map(area => [area.part, area]));
  const result = [];
  for (const area of before) {
    if (!area.content) continue;
    const next = upcoming.get(area.part);
    if (!next) { result.push(area); continue; }
    upcoming.delete(area.part);
    const [x, y, w, h] = area.rect, [u, v, a, b] = next.rect;
    const left = Math.min(x, u), top = Math.min(y, v);
    result.push({...area, rect: [left, top, Math.max(x + w, u + a) - left, Math.max(y + h, v + b) - top]});
  }
  return [...result, ...upcoming.values(), ...after.filter(area => area.content && !area.part)];
}

function protectedAt(project, frame, scene) {
  const areas = [...(project.platformSafeAreas || [])];
  const measured = project.hostMeasurements?.[frame];
  const time = frame / project.fps;
  if (!measured && project.captions?.some(item => item.start <= time && time < item.end)) {
    areas.push({name: '字幕', rect: [80, 1540, 920, 154]});
  }
  if (measured) areas.push(...measured);
  if (scene.shotType === 'evidence') {
    // Directed shots measure the actual fitted highlight after camera motion.
    // The legacy auto-zoom and source banner are not present in that branch.
    if (project.referenceRender?.version === 3) return areas;
    const {highlight, beat} = evidenceGeometry(project.assets[scene.assetId], scene.beats, frame);
    if (highlight) areas.push({name: beat.label || '证据高亮', rect: highlight, content: true});
    areas.push({name: '素材来源', rect: [72, 105, 780, 42], content: true});
  } else if (!measured && scene.beats?.length && !scene.replicaVisuals && !scene.cinema) {
    areas.push({name: '图解标题', rect: [84, 165, 912, 210], content: true},
      {name: '讲解主体', rect: [236, 525, 608, 664], content: true},
      {name: '讲解文字', rect: [84, 1320, 912, 208], content: true});
  }
  return areas;
}

// Draft settings are independent of the last solved placement. This allows a
// hidden or downsized inset to return when the artwork is replaced.
export function hostIntent(event) {
  const {autoLayout, dip, ...rest} = event;
  if (!autoLayout || event.locked) return rest;
  const {placement, ...base} = rest;
  return {...base, ...autoLayout};
}

function candidates(event, previous) {
  const result = [];
  if (event.composition === 'presenter' || event.composition === 'split') {
    result.push(event);
    for (const size of [.44, .38]) if (size < event.size) result.push({...event, size});
  }
  const inset = {...event, composition: 'inset', size: Math.min(event.size ?? .24, .30)};
  const positions = [...new Set([previous?.position, inset.position, ...hostPositions].filter(Boolean))];
  for (const size of [...new Set([inset.size, .21, .18, .15].filter(n => n <= inset.size))]) {
    const side = size * 1080;
    if (previous?.mode === 'pip' && previous.composition === 'inset' && previous.placement) {
      result.push({...inset, size, position: previous.position, placement: previous.placement});
    }
    for (const position of positions) result.push({...inset, size, position});
    // Search the side rails as well as the corners. The target is held for
    // the entire spoken passage, even when the active graphic changes.
    for (const y of [56, 420, 1520 - side, 678, 920, 210, 1110]) {
      for (const right of [inset.position?.endsWith('right'), !inset.position?.endsWith('right')]) {
        const x = right ? 980 - side : 48;
        const position = (y + side / 2 < 960 ? 'top-' : 'bottom-') + (right ? 'right' : 'left');
        result.push({...inset, size, position, placement: {x: x / 1080, y: y / 1920}});
      }
    }
  }
  return result;
}

function cost(candidate, intent, previous) {
  const box = hostTarget(candidate, 1080, 1920);
  const prior = previous?.mode === 'pip' ? hostTarget(previous, 1080, 1920) : null;
  const distance = prior ? Math.hypot(prior.x - box.x, prior.y - box.y) : 0;
  const [dx, dy] = intent.pointBias || [0, 0];
  const towardArt = (dx * (540 - box.x - box.width / 2) + dy * (900 - box.y - box.height / 2))
    / Math.max(.001, Math.hypot(dx, dy));
  return (candidate.composition !== intent.composition ? 100 : 0) - towardArt / 130 +
    Math.abs(intent.size - candidate.size) * 100 + distance / 180 +
    (candidate.position === intent.position ? 0 : 1) + (candidate.placement ? .25 : 0);
}

function checkSpan(previous, event, until, areas, collect = false) {
  const trail = previous ? [previous, event] : [event];
  const end = event.mode === 'pip' ? until : Math.min(until, event.endFrame);
  const found = new Map();
  const target = hostTarget(event, 1080, 1920);
  const steady = contentTarget(event);
  for (let frame = event.frame; frame < end; frame++) {
    const moving = frame < event.endFrame;
    const box = moving ? hostGeometry(trail, frame) : target;
    const view = moving ? contentGeometry(trail, frame) : steady;
    for (const area of areas[frame] || []) {
      const rect = area.content ? contentRect(area.rect, view) : area.rect;
      if (!intersectsHost(box, rect)) continue;
      if (!collect) return true;
      if (!found.has(area.name) || found.get(area.name).animating && !moving) {
        found.set(area.name, {eventId: event.id, frame, object: area.name, animating: moving});
      }
    }
  }
  return collect ? [...found.values()] : false;
}

function resolveEvent(intent, previous, until, areas) {
  if (intent.mode !== 'pip') return intent;
  const ranked = candidates(intent, previous).map(event => ({event, score: cost(event, intent, previous)}))
    .sort((a, b) => a.score - b.score);
  for (const composition of new Set(ranked.map(({event}) => event.composition))) {
    const group = ranked.filter(({event}) => event.composition === composition);
    const smooth = safeEntrance(group, previous, until, areas);
    if (smooth) return smooth;
    // Preserve the requested composition with a cut if only the path is unsafe.
    if (intent.durationFrames) {
      for (const {event} of group) {
        const cut = {...event, transition: 'cut', durationFrames: 0, endFrame: event.frame};
        if (!checkSpan(previous, cut, until, areas)) return cut;
      }
    }
  }
  return {...intent, mode: 'hidden', composition: 'visual'};
}

function safeEntrance(ranked, previous, until, areas) {
  for (const {event} of ranked) {
    const prior = previous?.mode === 'pip' && hostTarget(previous, 1080, 1920);
    const box = hostTarget(event, 1080, 1920);
    const far = prior && Math.hypot(box.x - prior.x, box.y - prior.y) > 650;
    if (!far || !event.durationFrames) {
      if (!checkSpan(previous, event, until, areas)) return event;
    }
    if (prior && event.durationFrames) {
      const dip = {...event, dip: true};
      if (!checkSpan(previous, dip, until, areas)) return dip;
    }
  }
  return null;
}

export function reviewHostLayout(project) {
  const events = [], issues = [], areas = [];
  const fixed = new Set(project.fixedHostIds);
  for (const scene of project.scenes) {
    let last = null;
    const cuts = new Set(scene.beats?.map(beat => beat.frame));
    for (let f = scene.start; f < scene.end; f++) {
      areas[f] = protectedAt(project, f, scene);
      if (cuts.has(f)) last = null;
      const sample = project.hostMeasurements?.[f];
      if (!sample) continue;
      if (last !== null && f - last > 1 && f - last <= 5 && scene.shotType !== 'evidence') {
        const swept = sweptAreas(project.hostMeasurements[last], sample);
        for (let i = last + 1; i < f; i++) areas[i].push(...swept);
      }
      last = f;
    }
  }
  for (const [index, original] of project.hostEvents.entries()) {
    const until = project.hostEvents[index + 1]?.frame ?? project.frames;
    const previous = events.at(-1);
    const intent = hostIntent(original);
    const manual = intent.locked || intent.placement;
    let event = original;
    if (!manual && !fixed.has(original.id)) {
      const base = {size: .24, composition: intent.mode === 'pip' ? 'inset' : 'visual', ...intent};
      event = resolveEvent(base, previous, until, areas);
      if (event.mode === 'hidden' && checkSpan(previous, event, until, areas)) {
        event = {...event, transition: 'cut', durationFrames: 0, endFrame: event.frame};
      }
      if (event.placement || event.dip || ['mode', 'size', 'position', 'composition', 'transition']
        .some(key => event[key] !== base[key])) {
        const {mode, size, position, composition, transition, durationFrames, endFrame} = base;
        event = {...event, autoLayout: {mode, size, position, composition, transition, durationFrames, endFrame}};
      }
    }
    const hits = checkSpan(previous, event, until, areas, true);
    if (hits.length) {
      const suggestion = hostPositions.find(position =>
        !checkSpan(previous, {...event, placement: undefined, position}, until, areas));
      issues.push(...hits.map(hit => ({...hit, suggestion: suggestion || '重新编排或隐藏'})));
    }
    events.push(event);
  }
  return {events, issues};
}

// Produce one swept envelope per beat and event, including exits crossing a cut.
// Both coordinates and motion envelopes are expressed in the model's own canvas.
export function sceneClearances(events, scene, project = {}) {
  const ranges = [];
  let current;
  for (let f = scene.start; f < scene.end; f++) {
    const box = hostGeometry(events, f);
    if (box.opacity < .05) { current = null; continue; }
    const event = events.findLast(item => item.frame <= f);
    const beat = Math.max(0, scene.beats.findLastIndex(item => item.frame <= f));
    const view = contentGeometry(events, f);
    const left = (box.x - view.x - 16) / view.scale / 2;
    const top = (box.y - view.y - 16) / view.scale / 2;
    const right = left + (box.width + 32) / view.scale / 2;
    const bottom = top + (box.height + 32) / view.scale / 2;
    if (!current || current.id !== event.id || current.beat !== beat || current.moving !== Boolean(box.animating)) {
      current = {id: event.id, beat, cue: scene.beats[beat].cue, from: f - scene.start,
        composition: event.composition, moving: Boolean(box.animating), locked: Boolean(event.locked),
        bounds: [Infinity, Infinity, -Infinity, -Infinity],
        screen: [Infinity, Infinity, -Infinity, -Infinity]};
      ranges.push(current);
    }
    current.to = f - scene.start + 1;
    const screen = current.screen;
    screen[0] = Math.min(screen[0], Math.floor(box.x / 2));
    screen[1] = Math.min(screen[1], Math.floor(box.y / 2));
    screen[2] = Math.max(screen[2], Math.ceil((box.x + box.width) / 2));
    screen[3] = Math.max(screen[3], Math.ceil((box.y + box.height) / 2));
    const b = current.bounds;
    b[0] = Math.min(b[0], Math.floor(left)); b[1] = Math.min(b[1], Math.floor(top));
    b[2] = Math.max(b[2], Math.ceil(right)); b[3] = Math.max(b[3], Math.ceil(bottom));
  }
  return ranges.map(({bounds: [l, t, r, b], ...range}) => {
    const rect = [limit(l, 0, 540), limit(t, 0, 960), limit(r, 0, 540), limit(b, 0, 960)];
    const gestures = [];
    for (const g of project.gestures || []) {
      const start = Math.max(scene.start + range.from, g.start);
      const end = Math.min(scene.start + range.to, g.end);
      if (start >= end) continue;
      const f = Math.floor((start + end) / 2);
      const box = hostGeometry(events, f);
      const pose = gestureAt(g, f, hostMediaStyle(box, project.hostMedia));
      if (!pose || pose.x < 0 || pose.x > box.width || pose.y < 0 || pose.y > box.height) continue;
      const view = contentGeometry(events, f);
      const at = [Math.round((box.x + pose.x - view.x) / view.scale / 2),
        Math.round((box.y + pose.y - view.y) / view.scale / 2)];
      const direction = [Math.round(pose.dx / view.scale / 2), Math.round(pose.dy / view.scale / 2)];
      gestures.push({kind: g.kind, frame: f - scene.start, at, ...(g.kind === 'point' && {direction})});
    }
    if (gestures.length) range.gestures = gestures;
    return {...range, rect: rect[2] > rect[0] && rect[3] > rect[1] ? rect : []};
  });
}
