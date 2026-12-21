import { readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import {bundleTimeline} from './render-assets.mjs';
import { renderStill, selectComposition } from '@remotion/renderer';

const [source, ...shots] = process.argv.slice(2);
const {hostMeasurements, hostEventDrafts, hostClearances, ...project} = JSON.parse(await readFile(source, 'utf8'));
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browserExecutable = process.env.CHROME_PATH || (existsSync(chrome) ? chrome : undefined);
const serveUrl = await bundleTimeline(source, project);
const inputProps = {project, frames: project.frames};
const chromiumOptions = (project.cinemaVersion === 1 || project.scenes.some(scene => scene.cinema?.length)) ? {gl: process.env.VIDEO_FACTORY_GL || 'angle'} : undefined;
try {
  const composition = await selectComposition({serveUrl, inputProps, browserExecutable, chromiumOptions, id: 'WorkbenchVideo'});
  for (let index = 0; index < shots.length; index += 2) {
    const output = shots[index];
    const frame = Math.max(0, Math.min(project.frames - 1, Number(shots[index + 1]) || 0));
    await renderStill({serveUrl, composition, inputProps, browserExecutable, chromiumOptions, frame, output, imageFormat: 'png', scale: 0.32});
  }
} finally {
  await rm(serveUrl, {recursive: true, force: true});
}
