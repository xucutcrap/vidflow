/** Pure frame, timecode, caption, loop, and keyboard math shared by workbench UI and tests. */

export function maxFrameOf(frames) {
  return Math.max(0, (Number(frames) || 1) - 1);
}

export function clampFrame(frame, frames) {
  const max = maxFrameOf(frames);
  const numeric = Number.isFinite(frame) ? Math.round(frame) : 0;
  return Math.max(0, Math.min(max, numeric));
}

/**
 * Half-open [start, end) scene lookup.
 * Returns the index of the scene covering `frame`, or the last scene when at/past end.
 */
export function sceneIndexAtFrame(scenes, frame) {
  if (!Array.isArray(scenes) || scenes.length === 0) return -1;
  const f = Math.max(0, Math.floor(Number(frame) || 0));
  for (let i = 0; i < scenes.length; i += 1) {
    const start = Number(scenes[i].start) || 0;
    const end = Number(scenes[i].end) || start;
    if (f >= start && f < end) return i;
  }
  if (f < (Number(scenes[0].start) || 0)) return 0;
  return scenes.length - 1;
}

/**
 * Caption lookup using actual fps and optional audioStart frame offset (for sample timelines).
 * Captions are stored in full-film seconds; sample timelines shift local frame by audioStart.
 */
export function captionIndexAtFrame(captions, frame, fps = 30, audioStart = 0) {
  if (!Array.isArray(captions) || captions.length === 0) return -1;
  const rate = Number(fps) > 0 ? Number(fps) : 30;
  const time = ((Number(frame) || 0) + (Number(audioStart) || 0)) / rate;
  return captions.findIndex(cue => time >= cue.start && time < cue.end);
}

/**
 * Convert a caption's full-film [start, end] seconds into local timeline frame bounds.
 */
export function captionToLocalFrames(cue, fps = 30, audioStart = 0, totalFrames = 1) {
  const rate = Number(fps) > 0 ? Number(fps) : 30;
  const offset = Number(audioStart) || 0;
  const start = clampFrame(Math.round(cue.start * rate - offset), totalFrames);
  const endRaw = Math.round(cue.end * rate - offset);
  const end = Math.max(start + 1, Math.min(Math.max(1, Number(totalFrames) || 1), endRaw));
  return {start, end};
}

/**
 * Compute local seconds for a caption on a sample timeline (subtracting audioStart / fps).
 */
export function captionLocalSeconds(cue, fps = 30, audioStart = 0) {
  const rate = Number(fps) > 0 ? Number(fps) : 30;
  const shift = (Number(audioStart) || 0) / rate;
  return {
    start: Math.max(0, cue.start - shift),
    end: Math.max(0, cue.end - shift),
  };
}

/**
 * Convert a normalized track pointer ratio [0, 1] to a frame index in [0, frames - 1].
 */
export function ratioToFrame(ratio, frames) {
  const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
  const total = Math.max(1, Number(frames) || 1);
  if (total <= 1) return 0;
  return clampFrame(Math.round(clamped * (total - 1)), total);
}

/**
 * Convert a frame index to percentage [0, 100] along a timeline of `frames`.
 */
export function frameToPercent(frame, frames) {
  const total = Math.max(1, Number(frames) || 1);
  if (total <= 1) return 0;
  return (clampFrame(frame, total) / (total - 1)) * 100;
}

/**
 * Convert a half-open [start, end) frame range to CSS {leftPct, widthPct}.
 */
export function rangeToPercent(start, end, frames) {
  const total = Math.max(1, Number(frames) || 1);
  const s = Math.max(0, Math.min(total, Number(start) || 0));
  const e = Math.max(s, Math.min(total, Number(end) || s));
  return {
    leftPct: (s / total) * 100,
    widthPct: Math.max(0.5, ((e - s) / total) * 100),
  };
}

/**
 * Determine whether single-shot loop should jump back to the shot's start frame.
 * Returns the target frame to seek to, or null when no loop jump is needed.
 */
export function loopWrapTarget(frame, scene, isLooping, isPlaying) {
  if (!isLooping || !isPlaying || !scene) return null;
  const start = Number(scene.start) || 0;
  const end = Number(scene.end) || start;
  if (end <= start) return null;
  if (frame >= end - 1 || frame < start) return start;
  return null;
}

/**
 * Format frame index as MM:SS.ff (2-digit frame within second).
 */
export function formatTimecode(frame, fps = 30) {
  const rate = Number(fps) > 0 ? Number(fps) : 30;
  const safe = Math.max(0, Math.round(Number(frame) || 0));
  const totalSeconds = Math.floor(safe / rate);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  const remFrames = safe % Math.round(rate);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(remFrames).padStart(2, '0')}`;
}

/**
 * Format seconds as M:SS.d (e.g. 0:04.2) for compact rails and labels.
 */
export function formatShortSeconds(seconds) {
  const safe = Math.max(0, Number(seconds) || 0);
  const mins = Math.floor(safe / 60);
  const secs = (safe % 60).toFixed(1).padStart(4, '0');
  return `${mins}:${secs}`;
}

/**
 * Format duration in Chinese-readable seconds/minutes.
 */
export function formatDurationLabel(seconds) {
  const safe = Math.max(0, Number(seconds) || 0);
  if (safe < 60) return `${safe.toFixed(1)} 秒`;
  const mins = Math.floor(safe / 60);
  const rem = Math.round(safe % 60);
  return rem ? `${mins} 分 ${rem} 秒` : `${mins} 分`;
}

/**
 * Decide whether the timeline transport should intercept Space / ArrowLeft / ArrowRight.
 * Returns false whenever focus is in an editable control, button, link, Ant Design select, or dialog.
 */
export function shouldHandleTimelineKey(event) {
  if (!event || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return false;
  if (![' ', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return false;
  const target = event.target;
  if (!target) return true;
  const tag = String(target.tagName || '').toUpperCase();
  if (['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A', 'OPTION'].includes(tag)) return false;
  if (target.isContentEditable) return false;
  if (typeof target.getAttribute === 'function') {
    const role = target.getAttribute('role');
    if (['button', 'combobox', 'listbox', 'option', 'menuitem', 'textbox', 'slider', 'dialog'].includes(role)) {
      return false;
    }
    if (target.getAttribute('contenteditable') === 'true') return false;
  }
  if (typeof target.closest === 'function') {
    const blocked = target.closest(
      'input,textarea,select,button,a,[contenteditable="true"],.ant-select,.ant-select-dropdown,.ant-modal,[role="dialog"],[role="listbox"],[role="menu"]',
    );
    if (blocked) return false;
  }
  return true;
}

/**
 * Parse 0-based scene index from a backend error message like "第 3 镜：...".
 * Returns null if no scene index is present.
 */
export function parseSceneErrorIndex(message) {
  if (typeof message !== 'string') return null;
  const match = message.match(/第\s*(\d+)\s*镜/);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed - 1 : null;
}

/**
 * Parse shot index, beat index, and field key from a backend validation message.
 * Example: "第 2 镜：第 1 拍：状态 / 对象名请控制在 1–10 字（当前 12 字）。"
 */
export function parseSceneErrorLocation(message) {
  if (typeof message !== 'string' || !message) {
    return {sceneIndex: null, beatIndex: null, field: null};
  }
  const sceneIndex = parseSceneErrorIndex(message);
  const beatMatch = message.match(/第\s*(\d+)\s*拍/);
  const beatNum = beatMatch ? Number(beatMatch[1]) : null;
  const beatIndex = Number.isInteger(beatNum) && beatNum >= 1 ? beatNum - 1 : null;

  let field = null;
  if (/动作词锚/.test(message)) field = 'cue';
  else if (/状态\s*\/\s*对象名|标注文字|画面标签/.test(message)) field = 'label';
  else if (/画面展示内容/.test(message)) field = 'value';
  else if (/标注框|标注坐标/.test(message)) field = 'rect';
  else if (/真实素材镜头/.test(message)) field = 'assetId';
  else if (/录屏起播/.test(message)) field = 'trim';
  else if (/切镜词锚|分镜词锚|首个分镜/.test(message)) field = 'anchor';
  else if (/本镜结论/.test(message)) field = 'takeaway';
  else if (/标题/.test(message)) field = 'title';
  else if (/主体动作/.test(message)) field = 'visualAction';
  else if (/机位与景别/.test(message)) field = 'camera';
  else if (/镜头类型/.test(message)) field = 'shotType';

  return {sceneIndex, beatIndex, field};
}

/**
 * Build a transparent recommendation reason matching scenarios.recommend_sample().
 */
export function recommendReason(scene, index) {
  if (!scene) return '';
  const parts = [];
  const beatCount = Array.isArray(scene.beats) ? scene.beats.length : 0;
  if (scene.shotType === 'evidence') parts.push('结合真实素材标注');
  if (beatCount > 1) parts.push(`含 ${beatCount} 个连续动作拍点`);
  else if (beatCount === 1) parts.push('结构聚焦于单一动作');
  if (index > 0) parts.push('非开场镜更能检验全片节奏与视觉呈现');
  return parts.length ? parts.join('，') : '最具代表性的核心段落';
}
