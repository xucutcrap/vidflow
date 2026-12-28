import {copyFile, mkdtemp, rm} from 'node:fs/promises';
import {constants, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {bundle} from '@remotion/bundler';

// The render and thumbnail CLIs each own one project per process. Remotion
// emulates its viewport but doesn't size desktop Chrome's native window.
// On macOS a parallel capture beyond that surface can tile the top-left
// corner. Allow room for the window frame and toolbar, even for portrait
// projects. The composition and capture scale still set the output size.
export function renderBrowser(project) {
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const executable = process.env.CHROME_PATH || (existsSync(chrome) ? chrome : undefined);
  if (!executable || process.platform !== 'darwin') return executable;
  process.env.VIDEO_FACTORY_CHROME = executable;
  process.env.VIDEO_FACTORY_WINDOW_SIZE = `${(project.width || 1080) + 64},${(project.height || 1920) + 192}`;
  return fileURLToPath(new URL('./render-chrome.sh', import.meta.url));
}

export async function bundleTimeline(source, project) {
  const folder = dirname(source);
  const assets = Object.values(project.assets || {});
  const live = project.productionMode === 'live_host';
  if (!live && (project.referenceRender?.version !== 3 || !assets.length)) {
    const publicDir = assets.length ? resolve(folder, 'evidence') : null;
    return bundle({entryPoint: 'workbench/video/index.jsx', publicDir, onProgress: () => {}});
  }
  // V3 can reference several independent recordings within a single shot.
  // Bundle only the job-local files selected in this timeline (also samples).
  if (assets.some(asset => !/^[A-Za-z0-9_-]+\.(?:png|mp4)$/.test(asset.file) || asset.file === 'host.mp4')) {
    throw new Error('素材文件名无效，请重新选择已上传的截图或录屏。');
  }
  const publicDir = await mkdtemp(join(tmpdir(), 'video-factory-render-'));
  try {
    const files = new Map(assets.map(({file}) => [file, resolve(folder, 'evidence', file)]));
    if (live) {
      const effects = project.hostEffects;
      const filename = effects?.cutout ? effects.id + '.mp4' : 'host.mp4';
      files.set('host.mp4', resolve(folder, 'recordings', project.recordingRevision, filename));
    }
    await Promise.all([...files].map(([name, path]) =>
      copyFile(path, join(publicDir, name), constants.COPYFILE_FICLONE)));
    return await bundle({entryPoint: 'workbench/video/index.jsx', publicDir, onProgress: () => {}});
  } finally {
    await rm(publicDir, {recursive: true, force: true});
  }
}
