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

export function assetLabel(asset, assets) {
  const duplicate = assets.some(other => other.id !== asset.id && other.name === asset.name);
  return asset.name + (duplicate ? ' · ' + asset.id.slice(0, 6) : '');
}

export function sampleIndices(sample) {
  const timeline = sample?.timeline;
  const first = (sample?.sceneIndex || 0) - (timeline?.sampleSceneOffset || 0);
  return (timeline?.scenes || []).map((_, i) => first + i);
}

// A draft may still be in browser storage from before Vibe Motion.
export function storyboardScenes(scenes, assets = []) {
  const generated = new Set(assets.filter(asset => asset.generated).map(asset => asset.id));
  return scenes.map(({referenceTrace, ...scene}) => {
    if (!scene.direction) return scene;
    const {references, modes, artKey, artBrief, alternative, assetIds = [], ...direction} = scene.direction;
    return {...scene, direction: {...direction, medium: 'vibe-motion', assetIds: assetIds.filter(id => !generated.has(id))}};
  });
}

export function newDirection() {
  return {
    family: 'original', medium: 'vibe-motion', intent: '', action: '',
    camera: {start: [0.5, 0.5, 1], end: [0.5, 0.5, 1]},
    captionY: 0.82, split: false, hold: false, transition: 'cut', needs: [], assetIds: [],
  };
}
