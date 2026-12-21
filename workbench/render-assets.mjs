import {copyFile, mkdtemp, rm} from 'node:fs/promises';
import {constants} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {bundle} from '@remotion/bundler';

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
