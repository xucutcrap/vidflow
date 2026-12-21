export const drawingLabels = {
  original: '自由绘制',
  'halftone-comic': '网点漫画',
  'paper-workbench': '纸面工作台',
  'screen-demo': '实操录屏与证据',
  dashboard: '软件仪表盘',
  editorial: '社论图表排印',
};

// Only validate explicit selections. Existing projects have a frozen reference.
export function missingReference(selection, profiles = []) {
  return !!selection?.referenceId && !profiles.some(p => p.usable && p.id === selection.referenceId &&
    (selection.referenceRevision === undefined || (p.evidenceRevision || '') === selection.referenceRevision));
}

export function referenceSelection(id, profile) {
  // An empty revision pins a legacy selection until a segmented analysis replaces it.
  const revision = profile?.evidenceRevision || profile?.evidence?.revision;
  return {referenceId:id, ...((revision || profile?.id === id) && {referenceRevision:revision || ''})};
}

export function assetLabel(asset, assets, mark = true) {
  if (!asset.generated) return asset.name;
  const prefix = mark && !asset.name.startsWith('示意插画') ? '示意插画 · ' : '';
  const duplicate = assets.some(other => other.id !== asset.id && other.name === asset.name);
  return prefix + asset.name + (duplicate ? ' · ' + asset.id.slice(0, 6) : '');
}

export function evidenceTime(seconds) {
  const tenths = Math.round(seconds * 10);
  return Math.floor(tenths / 600) + ':' + ((tenths % 600) / 10).toFixed(1).padStart(4, '0');
}

export function segmentLabel(segment) {
  return [segment.start == null ? "" : evidenceTime(segment.start) + '–' + evidenceTime(segment.end), segment.function,
    segment.modes?.join('、')].filter(Boolean).join(' · ');
}

// Boundaries belong to the incoming segment. A gap carries no evidence.
export function segmentAt(segments, time) {
  const index = segments.findIndex(segment => time >= segment.start && time < segment.end);
  if (index < 0 && segments.length && time === segments.at(-1).end) return segments.length - 1;
  return index;
}

// A field present in a correction becomes locked on future analyses.
export function evidenceEdit(revision, segment, original) {
  const patch = {id: segment.id};
  for (const key of ['function', 'action', 'camera', 'transition', 'note']) {
    if (segment[key] === undefined || segment[key] === original[key]) continue;
    const value = segment[key]?.trim() || '';
    if (value !== (original[key]?.trim() || '')) patch[key] = value;
  }
  if (segment.modes) {
    const modes = [...new Set(segment.modes.map(mode => mode.trim()).filter(Boolean))];
    if (JSON.stringify(modes) !== JSON.stringify(original.modes || [])) patch.modes = modes;
  }
  if (Object.keys(patch).length === 1) return null;
  return {evidenceEdits: {revision, segments: [patch]}};
}

export function sampleIndices(sample) {
  const timeline = sample?.timeline;
  const first = (sample?.sceneIndex || 0) - (timeline?.sampleSceneOffset || 0);
  return (timeline?.scenes || []).map((_, i) => first + i);
}

export function newDirection() {
  return {
    family: 'original', modes: [], references: [], intent: '', action: '',
    camera: {start: [0.5, 0.5, 1], end: [0.5, 0.5, 1]},
    captionY: 0.82, split: false, hold: false, transition: 'cut', needs: [], assetIds: [],
  };
}
