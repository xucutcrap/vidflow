import React from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {prepareArchive} from './archive';
import {FilmFrame} from './film';
import {beatTiming} from './beat-motion.mjs';
import {programStart} from './live-host';
import {contentGeometry, contentRect, hostGeometry, intersectsHost} from './host-layout.mjs';

const root = createRoot(document.getElementById('root'));
let project;
window.setAuditProject = async value => {
  project = value;
  if (project.scenes.some(s=>s.replicaVisuals?.some(v=>v.shots))) await prepareArchive();
  await Promise.all(Object.values(project.assets || {}).map(asset => {
    const src = '/evidence/' + asset.file;
    if (asset.kind === 'image') {
      const image = new Image();
      image.src = src;
      return image.decode();
    }
    return new Promise((resolve, reject) => {
      const video = document.createElement('video');
      video.preload = 'auto';
      video.onloadeddata = resolve;
      video.onerror = () => reject(new Error('录屏无法在工作台播放'));
      video.src = src;
    });
  }));
  const retimed = [];
  if (project.productionMode === 'live_host' && project.referenceRender?.version >= 2) {
    project.scenes.forEach((scene, i) => {
      if (scene.shotType !== 'mechanism') return;
      scene.replicaVisuals?.forEach((_, j) => {
        const timing = beatTiming(project, scene, j);
        if (timing.hold) retimed.push({scene: i + 1, beat: j + 1, ...timing});
      });
    });
  }
  return retimed;
};
window.auditFrame = frame => {
  const live = project.productionMode === 'live_host';
  const directed = project.referenceRender?.version === 3;
  flushSync(() => root.render(<div id="audit-frame" style={{position:'relative',width:project.width || 1080,
    height:project.height || 1920,overflow:'hidden'}}>
    <FilmFrame project={project} frame={frame} assetBase="/evidence/" audit/>
  </div>));
  const stage = document.getElementById('audit-frame').getBoundingClientRect();
  const incoming = document.querySelector('[data-slide="in"]')?.getBoundingClientRect();
  const visible = el => {
    // Outgoing artwork was checked on the previous shot's last frame. Do
    // not use its text, assets or motion to validate the incoming shot.
    if (el.closest('[data-slide="out"]')) return false;
    for (let node = el; node && node !== document.body; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) < .05) return false;
    }
    return true;
  };
  const within = (el, rect) => {
    const viewport = el.closest('[data-joint-content]')?.getBoundingClientRect() ?? stage;
    return {width: Math.min(viewport.right, stage.right, rect.right) - Math.max(viewport.left, stage.left, rect.left),
      height: Math.min(viewport.bottom, stage.bottom, rect.bottom) - Math.max(viewport.top, stage.top, rect.top)};
  };
  const boxes = [...document.querySelectorAll('[data-layout-text], [data-layout-caption]')].filter(visible).map(el => {
    const rect = el.getBoundingClientRect();
    const caption = el.hasAttribute('data-layout-caption');
    // Axis-aligned bounds of separate lines overlap while a group rotates.
    const matrix = el instanceof SVGTextElement && el.getScreenCTM();
    let corners;
    if (matrix && (matrix.b || matrix.c)) {
      const {x, y, width: w, height: h} = el.getBBox();
      corners = [[x,y], [x+w,y], [x+w,y+h], [x,y+h]].map(([u,v]) => {
        const pt = new DOMPoint(u, v).matrixTransform(matrix);
        return [pt.x-stage.left, pt.y-stage.top];
      });
    }
    return {text:el.textContent, caption, corners, part:el.dataset.visualText, sliding: Boolean(incoming && !caption),
      x:rect.left-stage.left, y:rect.top-stage.top, width:rect.width, height:rect.height};
  }).filter(box => box.width > 0 && box.height > 0);
  const hostOverlaps = [], hostAreas = [];
  if (live) {
    const programFrame = frame + programStart(project);
    const view = contentGeometry(project.hostEvents, programFrame);
    const box = hostGeometry(project.hostEvents, programFrame, stage.width, stage.height);
    // Store untransformed content bounds so a different candidate can be
    // scored against the same render. Captions remain in programme space.
    function protect(name, [x, y, w, h], content = true, part) {
      const rect = content ? [(x - view.x) / view.scale, (y - view.y) / view.scale,
        w / view.scale, h / view.scale] : [x, y, w, h];
      hostAreas.push({name, content, part, rect: rect.map(n => Math.round(n * 10) / 10)});
    }
    for (const item of boxes) protect(item.caption ? '字幕' : item.text,
      [item.x, item.y, item.width, item.height], !item.caption, item.part);
    for (const el of document.querySelectorAll('[data-host-protect], [data-host-focus] > [data-visual-shape]')) {
      if (!visible(el)) continue;
      const rect = el.getBoundingClientRect();
      protect(el.dataset.hostProtect || '关键动画', [rect.left - stage.left, rect.top - stage.top,
        Math.max(rect.width, 4), Math.max(rect.height, 4)], true, el.dataset.visualShape);
    }
    const focus = document.querySelector('[data-focus-bounds]')?.dataset.focusBounds;
    for (const [index, rect] of JSON.parse(focus || '[]').entries()) {
      if (rect.every(Number.isFinite)) hostAreas.push({name: '三维主体', rect, content: true, part: '3d-' + index});
    }
    for (const area of [...project.platformSafeAreas, ...hostAreas]) {
      if (intersectsHost(box, area.content ? contentRect(area.rect, view) : area.rect)) {
        hostOverlaps.push({object: area.name, frame: programFrame});
      }
    }
  }
  if (project.referenceRender?.version >= 2) {
    const archive = [...document.querySelectorAll('[data-archive-shot]')].find(visible);
    if (archive) {
      // Measure the artwork itself, before the caption and grain overlays.
      const thumb = document.createElement('canvas');
      thumb.width = 36;
      thumb.height = 54;
      const ctx = thumb.getContext('2d', {willReadFrequently: true});
      ctx.drawImage(archive, 0, 0, archive.width, archive.height*.85, 0, 0, 36, 54);
      const rgba = ctx.getImageData(0,0,36,54).data;
      return {boxes, hostOverlaps, hostAreas, shapes: {}, archive: Array.from(
        {length:36*54}, (_, i)=>rgba[i*4+1])};
    }
    const margin = Math.min(stage.width, stage.height) * .02;
    const shapes = {};
    const media = [];
    for (const el of document.querySelectorAll('[data-visual-shape]')) {
      if (!visible(el)) continue;
      const rect = el.getBoundingClientRect();
      const {width, height} = directed ? within(el, rect) : {
        width: Math.min(stage.right, rect.right) - Math.max(stage.left, rect.left),
        height: Math.min(stage.bottom, rect.bottom) - Math.max(stage.top, rect.top)};
      if (width < 0 || height < 0 || Math.max(width, height) < margin) continue;
      if (el.dataset.assetId) {
        if (Math.min(width, height) < margin) continue;
        media.push({id: el.dataset.assetId, part: el.dataset.visualShape,
          frame: el.hasAttribute('data-source-frame') ? Number(el.dataset.sourceFrame) : null});
      }
      if (el.closest('[data-reference-family]')?.dataset.referenceFamily === 'engraving-collage' &&
          (!el.closest('[data-host-focus]') || Math.max(width, height) < margin * 6)) continue;
      // Translating the entire cut is not an action by the subject.
      const origin = incoming || stage;
      shapes[el.dataset.visualShape] = [rect.left - origin.left, rect.top - origin.top, rect.width, rect.height];
      // A fade can finish a moving beat while all bounding boxes stay put.
      if (live) shapes[el.dataset.visualShape].push(Number(el.parentElement.getAttribute('opacity') ?? 1) * 100);
    }
    return {boxes, shapes, media, hostOverlaps, hostAreas};
  }
  if (project.cinemaVersion !== 1 && project.explainerCinemaVersion !== 1) return boxes;
  const source = document.querySelector('[data-commercial-canvas]');
  if (!source && project.explainerCinemaVersion === 1) return {boxes, hostOverlaps, hostAreas};
  if (!source) throw new Error('Commercial WebGL composition did not mount.');
  const raster = document.createElement('canvas');
  raster.width = 48;
  raster.height = 70;
  const context = raster.getContext('2d', {willReadFrequently:true});
  context.drawImage(source, 0, 120, 1080, 1420, 0, 0, raster.width, raster.height);
  const rgba = context.getImageData(0,0,raster.width,raster.height).data;
  const pixels = Array.from({length:rgba.length/4}, (_,i) =>
    Math.round(.2126*rgba[i*4] + .7152*rgba[i*4+1] + .0722*rgba[i*4+2]));
  return {boxes, pixels, hostOverlaps, hostAreas};
};
