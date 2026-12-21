import React, {useLayoutEffect, useRef, useState} from 'react';
import {useCurrentFrame, useCurrentScale} from 'remotion';
import {FilmFrame} from '../video/film';
import {programStart} from '../video/live-host';
import {hostPlacement, hostTarget, intersectsHost} from '../video/host-layout.mjs';

function visibleInPreview(element, stage) {
  for (let node = element; node !== stage; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) < .05) return false;
  }
  return true;
}

function protectedAreas(stage, project) {
  const bounds = stage.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return [];
  const scaleX = project.width / bounds.width;
  const scaleY = project.height / bounds.height;
  const areas = [...(project.platformSafeAreas || [])];
  for (const element of stage.querySelectorAll('[data-layout-text], [data-layout-caption], [data-host-protect], [data-host-focus] > :not(text)')) {
    if (!visibleInPreview(element, stage)) continue;
    const rect = element.getBoundingClientRect();
    const name = element.hasAttribute('data-layout-caption') ? '字幕' :
      element.dataset.hostProtect || element.parentElement?.dataset.hostFocus || element.textContent.trim();
    if (!name) continue;
    areas.push({name, rect: [(rect.left - bounds.left) * scaleX, (rect.top - bounds.top) * scaleY,
      rect.width * scaleX, rect.height * scaleY]});
  }
  return areas;
}

export function HostEditingFilm({project, editor, ...media}) {
  const frame = useCurrentFrame();
  const scale = useCurrentScale();
  const stageRef = useRef(null);
  const dragRef = useRef(null);
  const [areas, setAreas] = useState([]);
  const [draft, setDraft] = useState(null);
  const programFrame = frame + programStart(project);
  const active = project.hostEvents?.findLast(event => event.frame <= programFrame);
  const editable = editor?.enabled && !editor.playing && active?.mode === 'pip' &&
    !['split', 'presenter'].includes(active.composition) &&
    programFrame >= active.frame + (active.durationFrames || 0);
  const liveDraft = editable && draft?.id === active.id && draft.frame === frame ? draft.patch : null;
  const {width, height} = project;
  const box = editable ? hostTarget({...active, ...liveDraft}, width, height) : null;

  useLayoutEffect(() => {
    if (!editable || !scale) return;
    setAreas(protectedAreas(stageRef.current, project));
  }, [editable, frame, project, scale]);

  useLayoutEffect(() => {
    if (!dragRef.current || (editable && dragRef.current.frame === frame)) return;
    dragRef.current = null;
    setDraft(null);
  }, [editable, frame]);

  function begin(event, resize) {
    if (event.button !== 0 || !event.isPrimary || dragRef.current) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {pointer: event.pointerId, x: event.clientX, y: event.clientY,
      scale, box, frame, id: active.id, resize, patch: null};
  }

  function move(event) {
    const drag = dragRef.current;
    if (drag?.pointer !== event.pointerId || drag.frame !== frame || drag.id !== active?.id) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.patch && Math.hypot(dx, dy) < 2) return;
    drag.patch = hostPlacement(drag.box, dx / drag.scale, dy / drag.scale, width, height, drag.resize);
    setDraft({id: drag.id, frame, patch: drag.patch});
  }

  function finish(event, commit) {
    const drag = dragRef.current;
    if (drag?.pointer !== event.pointerId) return;
    if (commit) move(event);
    dragRef.current = null;
    setDraft(null);
    if (commit && editable && drag.frame === frame && drag.id === active.id && drag.patch) {
      editor.onChange(active.id, drag.patch);
    }
  }

  function nudge(event, resize) {
    const arrow = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]}[event.key];
    if (!arrow) return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.shiftKey ? 20 : 4;
    editor.onChange(active.id, hostPlacement(box, arrow[0] * step, arrow[1] * step, width, height, resize));
  }

  const controls = {
    onPointerMove: move,
    onPointerUp: event => finish(event, true),
    onPointerCancel: event => finish(event, false),
    onLostPointerCapture: event => finish(event, false),
    onClick: event => event.stopPropagation(),
    onDoubleClick: event => event.stopPropagation(),
  };
  const overlaps = box && [...new Set(areas.filter(area => intersectsHost(box, area.rect)).map(area => area.name))];
  return <div ref={stageRef} style={{position: 'absolute', inset: 0}}>
    <FilmFrame {...media} project={project} frame={frame} hostBox={liveDraft ? box : undefined}/>
    {box && scale > 0 && <div className={`wb-host-transform${overlaps.length ? ' is-overlapping' : ''}${active.cutout ? ' is-cutout' : ''}`}
      style={{left: box.x, top: box.y, width: box.width, height: box.height, '--host-unit': `${1 / scale}px`}}>
      <button {...controls} className="wb-host-move" type="button" title="拖动后锁定位置" aria-label={active.cutout ? '移动人像' : '移动真人圆窗'}
        onPointerDown={event => begin(event, false)} onKeyDown={event => nudge(event, false)}/>
      <button {...controls} className="wb-host-resize" type="button" title="拖动缩放" aria-label={active.cutout ? '缩放人像' : '缩放真人圆窗'}
        onPointerDown={event => begin(event, true)} onKeyDown={event => nudge(event, true)}>↘</button>
    </div>}
    {overlaps?.length > 0 && scale > 0 && <div className="wb-host-overlap" role="status"
      style={{'--host-unit': `${1 / scale}px`}}>遮挡{overlaps.slice(0, 2).join('、')}{overlaps.length > 2 ? '等内容' : ''}</div>}
  </div>;
}
