import {beatTiming, motionProgress} from './beat-motion.mjs';
import {layerPose} from './layer-pose.mjs';
import {cameraPose, slideAt} from './direction.mjs';

function numberValue(word) {
  const digits = '零一二三四五六七八九';
  const units = {十: 10, 百: 100, 千: 1000};
  let value = 0, current = 0;
  for (const char of word.replaceAll('两', '二').replaceAll('〇', '零')) {
    if (units[char]) {
      value += (current || 1) * units[char];
      current = 0;
    } else current = current * 10 + digits.indexOf(char);
  }
  return String(value + current);
}

function comparable(text) {
  return text.normalize('NFKC').toLowerCase()
    .replace(/[零〇一二两三四五六七八九十百千]+(?=个?半?(?:小时|分钟|秒|天|年|次|倍|元|人|万|亿))/gu, numberValue)
    .replace(/(\d+)个?半小时/g, '$1.5小时')
    .replace(/(\d+)个小时/g, '$1小时')
    .replace(/[\s,，。！？、：“”‘’的]/gu, '')
    .replace(/(基准|标准|用时)时间/gu, '$1');
}

// Compare whole statements. A shared noun, chart label or number alone
// cannot replace a sentence, especially if it contains a qualification.
export function repeatsCaption(caption, label) {
  const a = comparable(caption), b = comparable(label);
  return b.length >= 4 && (a === b || a.replace(/^(?:要达到|达到|这是|这里是)/u, '') === b);
}

export function captionInArtwork(project, scene, frame, text) {
  if (scene.shotType !== 'mechanism' || slideAt(project, scene, frame)) return false;
  const index = Math.max(0, scene.beats.findLastIndex(beat => beat.frame <= frame));
  const layers = scene.replicaVisuals?.[index]?.layers;
  if (!layers) return false;
  const progress = motionProgress(beatTiming(project, scene, index), frame);
  const camera = project.referenceRender.version === 3 ? cameraPose(scene, frame) : {x: 0, y: 0, scale: 1};
  const unit = 960 / Math.max(project.width, project.height);
  return layers.some(layer => layer.parts.some(part => {
    if (part[0] !== 'text' || part[4] === 'none' || !repeatsCaption(text, part[5])) return false;
    const [dx, dy, scale, angle, opacity] = layerPose(layer.keys, progress, layer.flow);
    if (opacity < .65 || Math.abs(angle) > 15 || scale < .5) return false;
    const [px, py] = layer.pivot;
    const x = ((part[1] - px) * scale + px + dx) / (project.width * unit) * camera.scale - camera.x;
    const y = ((part[2] - py) * scale + py + dy) / (project.height * unit) * camera.scale - camera.y;
    const half = part[3] * part[5].length * scale * camera.scale / (2 * project.width * unit);
    const height = part[3] * scale * camera.scale / (project.height * unit);
    return x >= half && x <= 1 - half && height >= .022 && y > height && y < .99;
  }));
}

// Keep the spoken wording intact, including decimal points and model names.
export function emphasis(text, scene) {
  const measured = text.match(/(?:\d+(?:\.\d+)?|[零一二两三四五六七八九十百千万亿]+)(?:个)?(?:半|多)?(?:小时|分钟|秒|天|年|次|倍|元|人|%|万|亿)|一半/u);
  if (measured) return measured[0];
  const named = text.match(/《[^》]+》|“[^”]+”|[a-z][a-z0-9]*(?:[-.+][a-z0-9]+)*(?: [A-Z][a-z]+)?/i);
  if (named) return named[0];
  const terms = [scene.title, ...scene.beats.map(b => b.label)].filter(Boolean);
  for (let size = Math.min(6, text.length - 1); size >= 2; size--) {
    for (let i = text.length - size; i >= 0; i--) {
      const phrase = text.slice(i, i + size);
      if (!/[的是了在把个和就能]/u.test(phrase) && terms.some(t => t.includes(phrase))) return phrase;
    }
  }
  return '';
}
