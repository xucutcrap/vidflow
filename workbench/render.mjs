import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {existsSync, linkSync, statfsSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {bundleTimeline} from './render-assets.mjs';
import {pictureRuns} from './picture-frames.mjs';
import {renderFrames, renderMedia, selectComposition, stitchFramesToVideo} from '@remotion/renderer';

const [source, output, frames, mode, cacheKey] = process.argv.slice(2);
const {hostMeasurements, hostEventDrafts, hostClearances, ...project} = JSON.parse(await readFile(source, 'utf8'));
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browserExecutable = process.env.CHROME_PATH || (existsSync(chrome) ? chrome : undefined);
const inputProps = {project, frames: Number(frames)};
const serveUrl = await bundleTimeline(source, project);
const commercial = (project.cinemaVersion === 1 || project.scenes.some(scene => scene.cinema?.length));
const live = project.productionMode === 'live_host';
const chromiumOptions = commercial ? {gl: process.env.VIDEO_FACTORY_GL || 'angle'} : undefined;
const settings = {serveUrl, inputProps, browserExecutable, chromiumOptions, logLevel: 'error'};

async function renderPicture(composition) {
  const options = {...settings, composition, codec: 'h264', scale: mode === 'final' ? 1 : 2 / 3,
    crf: commercial || project.scenario ? 17 : 19, concurrency: commercial ? 1 : 3, muted: true};
  const starts = mode === 'final' && !commercial && composition.durationInFrames === project.frames
    ? pictureRuns(project) : null;
  if (starts && starts.length < project.frames * .8) {
    const disk = statfsSync(dirname(output));
    if (disk.bavail * disk.bsize > 1024 ** 3 + starts.length * project.width * project.height) {
      const dir = await mkdtemp(join(dirname(output), 'video-factory-frames-'));
      try {
        // Some external volumes cannot hard-link held frames. Detect this
        // before starting Chromium and use the normal pipeline there.
        await writeFile(join(dir, 'probe'), '');
        linkSync(join(dir, 'probe'), join(dir, 'probe-link'));
        const props = {...inputProps, pictureFrames: starts};
        const filename = frame => join(dir, `${frame}.jpeg`);
        const {assetsInfo} = await renderFrames({...settings, inputProps: props,
          composition: {...composition, props, durationInFrames: starts.length},
          concurrency: options.concurrency, muted: true, imageFormat: 'jpeg', outputDir: null,
          onStart: () => {}, onFrameUpdate: count => console.log('progress ' + .8 * count / starts.length),
          onFrameBuffer: (buffer, index) => {
            const start = starts[index], end = starts[index + 1] ?? project.frames;
            writeFileSync(filename(start), buffer);
            for (let frame = start + 1; frame < end; frame++) linkSync(filename(start), filename(frame));
          }});
        await stitchFramesToVideo({assetsInfo: {...assetsInfo, firstFrameIndex: 0,
          imageSequenceName: join(dir, '%d.jpeg'), chunkLengthInSeconds: project.frames / composition.fps},
          width: composition.width, height: composition.height, fps: composition.fps,
          muted: true, codec: options.codec, crf: options.crf, outputLocation: output, force: true,
          onProgress: count => console.log('progress ' + (.8 + .2 * count / project.frames))});
        return;
      } catch (error) {
        if (!['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EMLINK', 'ENOSPC'].includes(error.code)) throw error;
        console.warn(`Frame reuse unavailable (${error.code}), rendering the full sequence.`);
      } finally {
        await rm(dir, {recursive: true, force: true});
      }
    }
  }
  if (!live) {
    return renderMedia({...options, outputLocation: output,
      onProgress: ({progress}) => console.log('progress ' + progress)});
  }

  // Recycle the decoder periodically. Keep programme frame numbers throughout:
  // range ends are inclusive, and the original audio is muxed once in media.py.
  const total = composition.durationInFrames;
  const chunk = 15 * composition.fps;
  const persist = cacheKey && total > chunk;
  const dir = persist ? join(dirname(source), '.picture-cache', 'parts')
    : await mkdtemp(join(dirname(output), 'video-factory-parts-'));
  if (persist) {
    if (await readFile(join(dir, 'key'), 'utf8').catch(() => '') !== cacheKey) {
      await rm(dir, {recursive: true, force: true});
      await mkdir(dir, {recursive: true});
      await writeFile(join(dir, 'key'), cacheKey);
    }
  }
  const checksum = async path => createHash('sha256').update(await readFile(path)).digest('hex');
  const files = [];
  let reported = -1;
  try {
    for (let start = 0; start < total; start += chunk) {
      const end = Math.min(start + chunk, total);
      const file = files.length + '.mp4';
      const path = join(dir, file);
      if (persist && existsSync(path) && await readFile(path + '.sha256', 'utf8').catch(() => '') === await checksum(path)) {
        console.log("usage cache " + start + " " + end + " " + Date.now() + " " + Date.now());
        files.push('file ' + file);
        console.log('progress ' + end / total);
        continue;
      }
      const render = concurrency => renderMedia({...options, concurrency,
        offthreadVideoCacheSizeInBytes: 256 * 1024 * 1024, offthreadVideoThreads: 2,
        outputLocation: total <= chunk ? output : join(dir, 'partial.mp4'), frameRange: [start, end - 1],
        onProgress: ({progress}) => {
          const value = (start + progress * (end - start)) / total;
          if (value <= reported) return;
          reported = value;
          console.log('progress ' + value);
        }});
      const measuredRender = async (concurrency, type) => {
        const at = Date.now();
        let ok = false;
        try {
          await render(concurrency);
          ok = true;
        } finally {
          console.log(['usage', type, start, end, at, Date.now(), ok ? 'ok' : 'failed'].join(' '));
        }
      };
      try {
        await measuredRender(options.concurrency, 'render');
      } catch (error) {
        if (!/EPIPE|Failed to fetch .*\/proxy\?|Could not extract frame/i.test(error.message)) throw error;
        console.warn(`Retrying frames ${start}–${end - 1} with a single renderer: ${error.message}`);
        await measuredRender(1, 'retry');
      }
      if (total > chunk) {
        await rename(join(dir, 'partial.mp4'), path);
        if (persist) await writeFile(path + '.sha256', await checksum(path));
      }
      files.push('file ' + file);
    }
    if (files.length > 1) {
      await writeFile(join(dir, 'parts.txt'), files.join('\n') + '\n');
      execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'concat', '-i', 'parts.txt',
        '-map', '0:v:0', '-c:v', 'copy', resolve(output)], {cwd: dir});
    }
  } finally {
    if (!persist) await rm(dir, {recursive: true, force: true});
  }
}

try {
  await renderPicture(await selectComposition({...settings, id: 'WorkbenchVideo'}));
} finally {
  await rm(serveUrl, {recursive: true, force: true});
}

// A completed multi-range render can leave native worker handles open. This
// CLI owns them. Exit only after the muxer and both cleanup blocks finish.
if (live) process.exit(0);
