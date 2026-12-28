import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import test from 'node:test';
import {renderBrowser} from '../workbench/render-assets.mjs';

test('macOS Chrome gets a native capture surface covering the entire composition', t => {
  t.mock.property(process, 'platform', 'darwin');
  t.mock.property(process, 'env', {...process.env, CHROME_PATH: '/usr/bin/printf'});
  for (const project of [{}, {width: 1920, height: 1080}, {width: 1440, height: 2560}]) {
    const launcher = renderBrowser(project);
    // Exercise the actual executable and argument forwarding without starting Chrome.
    const args = execFileSync(launcher, ['%s\n', '--headless=old', '--user-data-dir=/a b'],
      {encoding: 'utf8'}).trimEnd().split('\n');
    assert.deepEqual(args.slice(0, 2), ['--headless=old', '--user-data-dir=/a b']);
    const size = /^--window-size=(\d+),(\d+)$/.exec(args[2]);
    assert.ok(size && Number(size[1]) >= (project.width || 1080));
    // Desktop Chrome's toolbar used 143px on the machine that produced tiled frames.
    assert.ok(Number(size[2]) >= (project.height || 1920) + 143);
  }
});

test('other platforms keep the configured browser', t => {
  t.mock.property(process, 'platform', 'linux');
  t.mock.property(process, 'env', {...process.env, CHROME_PATH: '/custom/chromium'});
  assert.equal(renderBrowser({}), '/custom/chromium');
});
