"""Measure the real composition in Chromium before publishing a preview/export."""
import argparse
import json
import math
import statistics
import os
import sys
import tempfile
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright
from workbench import collage
from workbench.replica import caption_boundary, is_text_shadow


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def intersects(a, b):
    w = min(a['x'] + a['width'], b['x'] + b['width']) - max(a['x'], b['x'])
    h = min(a['y'] + a['height'], b['y'] + b['height']) - max(a['y'], b['y'])
    if w <= 2 or h <= 2:
        return False
    if not (a.get('corners') or b.get('corners')):
        return True

    def corners(box):
        x, y = box['x'], box['y']
        right, bottom = x + box['width'], y + box['height']
        return box.get('corners') or [(x, y), (right, y), (right, bottom), (x, bottom)]

    # A separating axis on either rectangle rules out a collision.
    first, second = corners(a), corners(b)
    for quad in (first, second):
        for (x, y), (u, v) in zip(quad[:2], quad[1:3]):
            nx, ny = y - v, u - x
            p, q = ([i*nx + j*ny for i, j in points] for points in (first, second))
            if min(max(p), max(q)) <= max(min(p), min(q)) + 2 * math.hypot(nx, ny):
                return False
    return True


def inspect(boxes, width=1080, height=1920, caption_safe=1550, *, caption_center=None, include_parts=False):
    problems = []
    if caption_center is not None:
        # A middle caption reserves a band. The lower panel can contain text.
        caption_safe = height * (caption_center - .045)
    caption_bottom = height * (caption_center + .045) if caption_center is not None else height
    # Text crossing the edge during an explicit pan is measured at rest
    # immediately after the transition. Captions remain in programme space.
    boxes = [box for box in boxes if not box.get('sliding')]
    for box in boxes:
        if box['x'] < -1 or box['y'] < -1 or box['x'] + box['width'] > width + 1 or box['y'] + box['height'] > height + 1:
            problems.append(('越出画面', box['text'], (box.get('part'),)))
        if not box['caption'] and box['y'] < caption_bottom and box['y'] + box['height'] > caption_safe:
            problems.append(('进入字幕预留区', box['text'], (box.get('part'),)))
    for i, first in enumerate(boxes):
        for second in boxes[i + 1:]:
            if intersects(first, second):
                problems.append(('与字幕重叠' if first['caption'] or second['caption'] else '文字重叠',
                                 first['text'] + ' / ' + second['text'], (first.get('part'), second.get('part'))))
    return problems if include_parts else [problem[:2] for problem in problems]


def replica_samples(project):
    """Sample each graphic at its keyframes and between them, grouped by beat."""
    samples = {}
    reference = project.get('referenceRender') or {}
    directed = reference.get('version') == 3
    for scene_number, scene in enumerate(project['scenes'], 1):
        if not directed and scene['shotType'] != 'mechanism':
            continue
        starts = [scene['start'], *(beat['frame'] for beat in scene['beats'][1:]), scene['end']]
        visuals = scene.get('replicaVisuals') or []
        for i, (start, end) in enumerate(zip(starts, starts[1:])):
            if directed or reference.get('family') == collage.FAMILY or reference.get('comic', {}).get('split'):
                for frame in range(start, end, max(1, project['fps'] // 4)):
                    samples[frame] = (scene_number, i + 1)
            if directed and scene['direction'].get('transition') in ('pan-up', 'pan-left'):
                for frame in range(start, min(end, scene['start'] + math.ceil(project['fps'] * .35) + 1)):
                    samples[frame] = (scene_number, i + 1)
            positions = {0, .25, .5, .75, 1}
            if i < len(visuals):
                for layer in visuals[i]['layers']:
                    keys = [0, *(key[0] for key in layer['keys']), 1]
                    positions.update(keys)
                    positions.update((a + b) / 2 for a, b in zip(keys, keys[1:]))
            for pos in positions:
                samples[start + round((end - start - 1) * pos)] = (scene_number, i + 1)
    return samples


def inspect_motion(samples, scale, *, allow_still=False):
    extents = {}
    for shapes in samples:
        for key, rect in shapes.items():
            extents.setdefault(key, []).append(rect[:4])
    if not extents:
        return "画面没有可见的主体图形"
    if not allow_still and not any(max(axis) - min(axis) >= scale * .004
               for rects in extents.values() for axis in zip(*rects)):
        return "没有观察到主体图形移动、旋转或缩放"
    return None


def inspect_media(scene, beat, observations):
    """Check fitted media in the viewport and report actual source-frame spans.

    Source advancement only identifies playback, not the content of the clip.
    """
    if scene['shotType'] == 'evidence':
        expected = {'evidence': scene['assetId']}
    else:
        visual = scene['replicaVisuals'][beat - 1]
        expected = {f'{i}:{j}': part[5] for i, layer in enumerate(visual['layers'])
                    for j, part in enumerate(layer['parts']) if part[0] == 'asset'}
    spans = []
    for part, key in expected.items():
        visible = [obs for obs in observations if obs['part'] == part and obs['id'] == key]
        if not visible:
            return f'镜内素材 {key} 未出现在可见画面内', spans
        frames = [obs['frame'] for obs in visible if obs['frame'] is not None]
        spans.append({'part': part, 'assetId': key, 'samples': len(visible),
                      'sourceFrames': [min(frames), max(frames)] if frames else None})
    return None, spans


def inspect_panels(samples, width, height, center):
    """Require sustained artwork in both panels; ignore offstage shapes and the gutter."""
    upper, lower = (center - .04) * height, (center + .04) * height
    def populated(shapes, top, bottom):
        for x, y, w, h, *_ in shapes.values():
            visible_w = min(width, x + w) - max(0, x)
            visible_h = min(bottom, y + h) - max(top, y)
            if visible_w >= width * .08 and visible_h >= (bottom - top) * .15:
                return True
        return False
    for label, top, bottom in (("上格", 0, upper), ("下格", lower, height)):
        if sum(populated(shapes, top, bottom) for shapes in samples) * 2 < len(samples):
            return f"漫画{label}缺少可见场景，请绘制与本拍相关的环境或角色动作"


def measure_frames(page, frames):
    # Keep synchronous DOM measurements in order, with fewer browser round trips.
    for start in range(0, len(frames), 24):
        batch = list(frames[start:start + 24])
        yield from zip(batch, page.evaluate('frames => frames.map(frame => window.auditFrame(frame))', batch), strict=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('bundle')
    parser.add_argument('timeline')
    parser.add_argument('report')
    parser.add_argument('--assets', type=Path)
    args = parser.parse_args()
    project = json.loads(Path(args.timeline).read_text(encoding='utf-8'))
    width, height = project.get('width', 1080), project.get('height', 1920)
    reference = project.get('referenceRender')
    replica = bool(reference and reference.get('version') in (2, 3))
    directed = replica and reference.get('version') == 3
    live = project.get('productionMode') == 'live_host'
    caption_safe = height * caption_boundary(reference) if reference and not directed else 1550
    if not isinstance(project.get('frames'), int) or project['frames'] < 1:
        raise ValueError('时间线帧数无效')
    with tempfile.TemporaryDirectory(prefix='layout-audit-') as tmp:
        if args.assets:
            Path(tmp, 'evidence').symlink_to(args.assets.resolve(), target_is_directory=True)
        Path(tmp, 'index.html').write_text('<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"><div id="root"></div><script src="app.js"></script></body></html>', encoding='utf-8')
        Path(tmp, 'app.js').write_bytes(Path(args.bundle).read_bytes())
        from functools import partial
        server = ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=tmp))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with sync_playwright() as p:
                chrome = os.getenv('CHROME_PATH', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
                browser = p.chromium.launch(executable_path=chrome if Path(chrome).is_file() else None, headless=True,
                                            args=['--enable-unsafe-swiftshader'])
                try:
                    page = browser.new_page(viewport={'width': width, 'height': height}, device_scale_factor=1)
                    page.goto(f'http://127.0.0.1:{server.server_port}/', wait_until='load')
                    page.evaluate('document.fonts.ready')
                    retimed = page.evaluate('project => window.setAuditProject(project)', project)
                    problems = {}
                    mixed = project.get('explainerCinemaVersion') == 1
                    commercial = project.get('cinemaVersion') == 1 or mixed
                    frames = project['frames']
                    quality = []
                    shot_samples = {}
                    visual_samples = replica_samples(project) if replica else {}
                    # Original keyframe positions no longer describe these beats.
                    # Check the actual poses, including every frame before the cut.
                    for item in retimed:
                        visual_samples.update((frame, (item['scene'], item['beat']))
                                              for frame in range(item['start'], item['end']))
                    if commercial:
                        checked = set()
                        for scene_number, scene in enumerate(project['scenes'], 1):
                            if mixed and not live and scene.get('shotType') == 'evidence':
                                checked.update(range(scene['start'], scene['end']))
                            if live:
                                checked.update((scene['start'], scene['end'] - 1))
                                for beat in scene['beats']:
                                    checked.update(range(beat['frame'], beat['frame'] + 11))
                            for shot_number, shot in enumerate(scene.get('cinema', []), 1):
                                start, end = shot['start'], shot['end']
                                active_frames = range(start, min(end, frames))
                                if not active_frames:
                                    continue
                                indices = {round(start + (end-start-1)*p) for p in (
                                    0, .09, .24, .40, .56, .72, .88, 1,
                                    shot['action']['at'] + shot['action']['length']*.5,
                                )}
                                indices = sorted(f for f in indices if f in active_frames)
                                shot_samples.update((f, (scene_number, shot_number)) for f in indices)
                        checked.update(shot_samples)
                        for caption in project['captions']:
                            audio_start = project.get('audioStart', 0)
                            start = max(0, math.ceil(caption['start'] * project['fps']) - audio_start)
                            if start < frames and (start + audio_start) / project['fps'] < caption['end']:
                                checked.add(start)
                        frame_list = sorted(frame for frame in checked if 0 <= frame < frames)
                    elif reference:
                        checked = {0, frames - 1, *visual_samples}
                        for scene in project['scenes']:
                            checked.update((scene['start'], scene['end'] - 1))
                            for beat in scene['beats']:
                                checked.update((beat['frame'], beat['frame'] + 5, beat['frame'] + 10))
                        for cue in project['captions']:
                            checked.add(math.ceil(cue['start'] * project['fps']) -
                                        project.get('previewStartFrame', project.get('audioStart', 0)))
                        frame_list = sorted(frame for frame in checked if 0 <= frame < frames)
                    else:
                        frame_list = range(frames)
                    if live:
                        offset = project.get('previewStartFrame', 0)
                        transitions = {frame - offset for event in project['hostEvents']
                                       for frame in range(event['frame'], event.get('autoLayout', event)['endFrame'] + 1)
                                       if 0 <= frame - offset < frames}
                        # Measure moving artwork between its authored keys as well.
                        frame_list = sorted(set(frame_list) | transitions | set(range(0, frames, 5)))
                    by_shot = {}
                    by_beat = {}
                    by_media = {}
                    media_report = []
                    host_overlaps = {}
                    host_measurements = {}
                    for frame, measured in measure_frames(page, frame_list):
                        boxes = measured['boxes'] if commercial or replica else measured
                        scene = next((i + 1 for i, s in enumerate(project['scenes']) if s['start'] <= frame < s['end']), 0)
                        visual = project['scenes'][scene - 1] if replica and scene else None
                        beat = 1 + sum(item['frame'] <= frame for item in visual['beats'][1:]) if visual else None
                        center = visual['direction'].get('captionY') if directed and visual else None
                        for kind, text, parts in inspect(boxes, width, height, caption_safe,
                                                         caption_center=center, include_parts=True):
                            if (kind == '文字重叠' and visual
                                    and is_text_shadow(visual.get('replicaVisuals'), beat, parts)):
                                continue
                            key = (scene, kind, text, beat, parts)
                            if key not in problems:
                                problems[key] = {'scene': scene, 'frame': frame, 'seconds': round(frame / project['fps'], 3), 'problem': kind, 'text': text}
                                if beat and any(parts):
                                    problems[key].update(beat=beat, parts=[part for part in parts if part])
                        if live:
                            host_measurements[frame + offset] = measured.get('hostAreas', [])
                            for overlap in measured.get('hostOverlaps', []):
                                match = next((event for event in reversed(project['hostEvents'])
                                              if event['frame'] <= overlap['frame']), {})
                                host_overlaps.setdefault((match.get('id'), overlap['object']),
                                                         {**overlap, "eventId": match.get('id')})
                        if frame in shot_samples:
                            if 'pixels' in measured:
                                by_shot.setdefault(shot_samples[frame], []).append((frame, measured['pixels']))
                        if frame in visual_samples:
                            by_beat.setdefault(visual_samples[frame], []).append(
                                (frame, measured.get('archive', measured['shapes'])))
                            if directed:
                                by_media.setdefault(visual_samples[frame], []).extend(measured.get('media', []))
                    for (scene, beat), samples in by_beat.items():
                        shot = project['scenes'][scene - 1]
                        settings = shot['direction'] if directed else reference
                        error, spans = inspect_media(shot, beat, by_media[scene, beat]) if directed else (None, [])
                        if spans:
                            media_report.append({'scene': scene, 'beat': beat, 'assets': spans})
                        playing = any(asset['sourceFrames'] and asset['sourceFrames'][1] > asset['sourceFrames'][0]
                                      for asset in spans)
                        if error or shot['shotType'] == 'evidence':
                            pass
                        elif isinstance(samples[0][1], list):
                            error = collage.inspect_sequence(samples, project['fps'])
                        elif settings.get('family') == collage.FAMILY and not settings.get('hold'):
                            error = collage.inspect_action(samples, min(width, height), project['fps'])
                        else:
                            error = inspect_motion([shapes for _, shapes in samples], min(width, height),
                                                   allow_still=settings.get('hold') or playing)
                            comic = settings if directed else reference.get('comic') or {}
                            if not error and comic.get('split'):
                                error = inspect_panels([shapes for _, shapes in samples], width, height, comic['captionY'])
                        if error:
                            frame = samples[0][0]
                            problems[(scene, error, beat)] = {'scene': scene, 'frame': frame,
                                'seconds': round(frame / project['fps'], 3), 'problem': error, 'text': f'第 {beat} 拍'}
                    for item in retimed:
                        scene, beat = item['scene'], item['beat']
                        samples = by_beat[scene, beat]
                        last = samples[-1][1]
                        # Compare against the final pose rather than accumulating
                        # sub-pixel differences between slow adjacent frames.
                        still = 0
                        for _, shapes in reversed(samples):
                            if shapes.keys() != last.keys() or any(
                                    abs(a - b) >= .5 for key in last for a, b in zip(shapes[key], last[key])):
                                break
                            still += 1
                        item['stillFrames'] = still
                        if still > project['fps'] / 2:
                            frame = item['end'] - still
                            error = '动画收尾连续静止超过半秒'
                            problems[(scene, error, beat)] = {'scene': scene, 'beat': beat, 'frame': frame,
                                'seconds': round(frame / project['fps'], 3), 'problem': error, 'text': f'第 {beat} 拍'}
                    for (scene, shot), samples in by_shot.items():
                        spreads = [statistics.pstdev(pixels) for _, pixels in samples]
                        differences = [statistics.fmean(abs(x-y) for x, y in zip(a[1], b[1]))
                                       for a, b in zip(samples, samples[1:])]
                        peak = max(differences, default=0)
                        error = ""
                        if statistics.median(spreads) < 3:
                            error = "主体不可辨识或镜头近乎空白"
                        elif len(samples) > 3 and peak < .38:
                            error = "主动作或运镜在实际渲染中几乎不可见"
                        quality.append({'scene': scene, 'shot': shot, 'contrast': round(statistics.median(spreads),2),
                                        'motion': round(peak,2), 'issue': error})
                        if error:
                            frame = samples[0][0]
                            problems[(scene, error, shot)] = {'scene': scene, 'frame': frame,
                                'seconds': round(frame / project['fps'], 3), 'problem': error, 'shot': shot, 'text': f'第 {shot} 个子镜头'}
                    report = {'framesChecked': len(frame_list), 'fps': project['fps'], 'problems': list(problems.values())}
                    if directed:
                        report['mediaPlayback'] = media_report
                    if commercial:
                        report['shots'] = quality
                    if live:
                        report['retimedBeats'] = retimed
                        report['hostOverlaps'] = list(host_overlaps.values())
                        report['hostMeasurements'] = host_measurements
                    Path(args.report).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
                    print(json.dumps({k: v for k, v in report.items() if k != 'hostMeasurements'}, ensure_ascii=False))
                    return 1 if problems else 0
                finally:
                    browser.close()
        finally:
            server.shutdown()
            server.server_close()
            thread.join()


if __name__ == '__main__':
    sys.exit(main())
