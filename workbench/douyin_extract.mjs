#!/usr/bin/env node
/**
 * Extract public Douyin video metadata and direct CDN playback URLs
 * by loading the public video page in a clean guest Chrome session via CDP.
 *
 * - Zero login / zero cookies / zero third-party npm dependencies.
 * - Never attempts to solve or bypass CAPTCHAs or verification gates.
 * - Outputs a single JSON object to stdout.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

const CDN_HOST_SUFFIXES = [
  'douyinvod.com',
  'zjcdn.com',
  'bytevcloudapi.com',
  'bytecdn.cn',
  'snssdk.com',
  'amemv.com',
];

function findChrome() {
  for (const candidate of CHROME_CANDIDATES) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function isDirectCdnUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    return CDN_HOST_SUFFIXES.some(suffix => host === suffix || host.endsWith('.' + suffix));
  } catch {
    return false;
  }
}

function isDouyinAllowedUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      isDirectCdnUrl(rawUrl) ||
      host === 'www.douyin.com' ||
      host === 'douyin.com' ||
      host === 'www.iesdouyin.com' ||
      host === 'iesdouyin.com'
    );
  } catch {
    return false;
  }
}

function scoreBitRate(item) {
  const isH264 = Number(item?.is_h265) === 0 ? 1 : 0;
  const width = Number(item?.play_addr?.width || 0);
  const height = Number(item?.play_addr?.height || 0);
  const pixels = width * height;
  const bitRate = Number(item?.bit_rate || 0);
  const hasDirectCdn = (item?.play_addr?.url_list || []).some(isDirectCdnUrl) ? 1 : 0;
  // Prefer H.264 for universal player/editor compatibility, then direct CDN, then resolution, then bitrate.
  return [isH264, hasDirectCdn, pixels, bitRate];
}

function compareScores(a, b) {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return b[i] - a[i];
  }
  return 0;
}

function collectCandidateUrls(aweme) {
  const video = aweme?.video || {};
  const bitRates = Array.isArray(video.bit_rate) ? [...video.bit_rate] : [];
  bitRates.sort((a, b) => compareScores(scoreBitRate(a), scoreBitRate(b)));

  const ordered = [];
  const seen = new Set();
  const pushUrl = url => {
    if (typeof url !== 'string' || !url.startsWith('http')) return;
    if (!isDouyinAllowedUrl(url)) return;
    if (seen.has(url)) return;
    seen.add(url);
    ordered.push(url);
  };

  // Pick URLs from best-ranked streams first, prioritizing direct CDN mirrors over douyin.com redirects.
  const bestStream = bitRates[0] || null;
  for (const stream of bitRates.slice(0, 4)) {
    const list = stream?.play_addr?.url_list || [];
    for (const url of list.filter(isDirectCdnUrl)) pushUrl(url);
  }
  const fallbackPlayList = video?.play_addr?.url_list || [];
  for (const url of fallbackPlayList.filter(isDirectCdnUrl)) pushUrl(url);

  for (const stream of bitRates.slice(0, 2)) {
    const list = stream?.play_addr?.url_list || [];
    for (const url of list) pushUrl(url);
  }
  for (const url of fallbackPlayList) pushUrl(url);

  return { ordered, bestStream };
}

function buildResultFromAweme(aweme, expectedVideoId) {
  const video = aweme?.video || {};
  const { ordered, bestStream } = collectCandidateUrls(aweme);
  if (!ordered.length) return null;

  const coverUrl =
    video?.origin_cover?.url_list?.[0] ||
    video?.cover?.url_list?.[0] ||
    video?.dynamic_cover?.url_list?.[0] ||
    null;

  const rawDuration = Number(aweme?.duration || video?.duration || 0);
  const durationSec = rawDuration > 1000 ? Math.round((rawDuration / 1000) * 100) / 100 : (rawDuration || null);

  const width = Number(bestStream?.play_addr?.width || video?.width || 0) || null;
  const height = Number(bestStream?.play_addr?.height || video?.height || 0) || null;
  const fps = Number(bestStream?.FPS || 0) || null;
  const expectedBytes = Number(bestStream?.play_addr?.data_size || video?.play_addr?.data_size || 0) || null;
  const createTime = Number(aweme?.create_time || 0);
  const uploadDate = createTime
    ? new Date(createTime * 1000).toISOString().slice(0, 10).replace(/-/g, '')
    : '';

  return {
    ok: true,
    source: 'aweme_detail',
    videoId: String(aweme?.aweme_id || expectedVideoId || ''),
    title: String(aweme?.desc || aweme?.preview_title || '').trim(),
    description: String(aweme?.desc || '').trim(),
    author: String(aweme?.author?.nickname || '').trim(),
    duration: durationSec,
    width,
    height,
    fps,
    expectedBytes,
    uploadDate,
    coverUrl: typeof coverUrl === 'string' && coverUrl.startsWith('http') ? coverUrl : null,
    codec: bestStream ? (Number(bestStream.is_h265) === 0 ? 'h264' : 'h265') : null,
    gearName: bestStream?.gear_name || null,
    candidateUrls: ordered.slice(0, 12),
  };
}

async function launchChrome(chromePath, userDataDir) {
  const proc = spawn(
    chromePath,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--disable-extensions',
      '--mute-audio',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );

  const wsUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('启动本机 Chrome 超时。')), 15000);
    let stderrBuf = '';
    proc.stderr.on('data', chunk => {
      stderrBuf += chunk.toString();
      const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    proc.once('error', err => {
      clearTimeout(timer);
      reject(err);
    });
    proc.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`本机 Chrome 意外退出（code=${code}）。`));
    });
  });

  return { proc, wsUrl };
}

async function closeChrome(proc, userDataDir) {
  if (proc && proc.exitCode === null) {
    await new Promise(resolve => {
      proc.once('exit', resolve);
      try {
        proc.kill('SIGTERM');
      } catch {
        resolve();
        return;
      }
      setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {}
        resolve();
      }, 3000);
    });
  }
  if (userDataDir) {
    try {
      rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {}
  }
}

async function extractDouyinPublicVideo(targetUrl, expectedVideoId, timeoutMs = 22000) {
  const chromePath = findChrome();
  if (!chromePath) {
    return {
      ok: false,
      blocked: false,
      error: '未找到本机 Google Chrome / Chromium，无法打开抖音公开页提取直链。',
    };
  }

  const userDataDir = mkdtempSync(join(tmpdir(), 'vf-douyin-cdp-'));
  let proc = null;
  let ws = null;

  try {
    const launched = await launchChrome(chromePath, userDataDir);
    proc = launched.proc;
    const baseHttp = launched.wsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '');
    const targets = await fetch(`${baseHttp}/json/list`).then(r => r.json());
    const pageTarget = targets.find(t => t.type === 'page') || targets[0];
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error('无法连接到本机 Chrome 调试页面。');
    }

    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error('Chrome DevTools WebSocket 连接失败。'));
    });

    let seq = 0;
    const pending = new Map();
    const detailRequests = new Map(); // requestId -> { url, status }
    const finishedDetails = [];
    const directMediaUrls = [];

    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });

    ws.onmessage = event => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || 'CDP error'));
        else resolve(msg.result);
        return;
      }
      if (msg.method === 'Network.responseReceived') {
        const { requestId, response } = msg.params || {};
        const url = response?.url || '';
        const mime = (response?.mimeType || '').toLowerCase();
        if (url.includes('/aweme/v1/web/aweme/detail') && response?.status === 200) {
          detailRequests.set(requestId, { url, status: response.status });
        }
        // Only record complete MP4 video URLs (skip separated DASH audio/video-only segments).
        if (
          isDirectCdnUrl(url) &&
          mime.startsWith('video/') &&
          !url.includes('media-video-') &&
          !url.includes('media-audio-') &&
          !url.includes('uuu_265.mp4')
        ) {
          directMediaUrls.push(url);
        }
      } else if (msg.method === 'Network.loadingFinished') {
        const { requestId } = msg.params || {};
        if (detailRequests.has(requestId)) {
          finishedDetails.push(requestId);
        }
      }
    };

    await send('Page.enable');
    await send('Network.enable');
    await send('Runtime.enable');
    await send('Page.navigate', { url: targetUrl });

    const deadline = Date.now() + timeoutMs;
    let extracted = null;
    const inspectedIds = new Set();

    while (Date.now() < deadline && !extracted) {
      for (const reqId of finishedDetails) {
        if (inspectedIds.has(reqId)) continue;
        inspectedIds.add(reqId);
        try {
          const body = await send('Network.getResponseBody', { requestId: reqId });
          const text = body.base64Encoded
            ? Buffer.from(body.body, 'base64').toString('utf8')
            : body.body;
          const parsed = JSON.parse(text);
          const aweme = parsed?.aweme_detail;
          if (aweme && (!expectedVideoId || String(aweme.aweme_id) === String(expectedVideoId))) {
            const built = buildResultFromAweme(aweme, expectedVideoId);
            if (built) {
              extracted = built;
              break;
            }
          }
        } catch {
          // Ignore non-JSON or evicted body and continue checking other responses.
        }
      }
      if (extracted) break;
      await new Promise(r => setTimeout(r, 250));
    }

    if (extracted) {
      return extracted;
    }

    // Fallback: inspect rendered page HTML/metadata once without bypassing any verification gate.
    const pageInfo = await send('Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => {
        const title = document.title || '';
        const href = location.href || '';
        const bodyText = (document.body?.innerText || '').slice(0, 600);
        const html = (document.documentElement?.outerHTML || '')
          .replace(/\\\\u002[fF]/g, '/')
          .replace(/\\\\u0026/g, '&')
          .replace(/\\\\\\//g, '/')
          .replace(/&amp;/g, '&');
        const rawUrls = Array.from(new Set(
          (html.match(/https?:\\/\\/[a-z0-9.-]+\\.(?:zjcdn|douyinvod|bytevcloudapi)\\.com[^"'<>\\s\\\\)]+/gi) || [])
            .filter(u => !u.includes('media-video-') && !u.includes('media-audio-') && !u.includes('uuu_265.mp4'))
            .sort((a, b) => (b.includes('mime_type=video') ? 1 : 0) - (a.includes('mime_type=video') ? 1 : 0))
        ));
        return { title, href, bodyText, rawUrls: rawUrls.slice(0, 10) };
      })()`,
    });
    const dom = pageInfo?.result?.value || {};
    const combinedUrls = Array.from(new Set([...directMediaUrls, ...(dom.rawUrls || [])])).filter(isDirectCdnUrl);

    if (combinedUrls.length > 0) {
      const cleanTitle = String(dom.title || '').replace(/\s*-\s*抖音\s*$/, '').trim();
      return {
        ok: true,
        source: 'page_html',
        videoId: String(expectedVideoId || ''),
        title: cleanTitle,
        description: cleanTitle,
        author: '',
        duration: null,
        width: null,
        height: null,
        fps: null,
        expectedBytes: null,
        uploadDate: '',
        coverUrl: null,
        codec: null,
        gearName: null,
        candidateUrls: combinedUrls.slice(0, 10),
      };
    }

    const verificationSignal =
      /verify|captcha|middle_page/i.test(dom.href || '') ||
      /验证码|安全验证|拖动滑块|人机验证|请完成验证/.test((dom.title || '') + ' ' + (dom.bodyText || ''));

    if (verificationSignal) {
      return {
        ok: false,
        blocked: true,
        error: '抖音公开页当前触发了人机验证，工作台不做验证绕过，请稍后重试或直接在浏览器打开原链接。',
      };
    }

    return {
      ok: false,
      blocked: false,
      error: '未能从抖音公开页提取到视频直链，该作品可能已删除、设为私密或页面结构已变化。',
    };
  } catch (err) {
    return {
      ok: false,
      blocked: false,
      error: `打开抖音公开页失败：${err?.message || String(err)}`,
    };
  } finally {
    try {
      ws?.close();
    } catch {}
    await closeChrome(proc, userDataDir);
  }
}

const [targetUrl, expectedVideoId = '', timeoutArg = '22000'] = process.argv.slice(2);
if (!targetUrl) {
  console.log(JSON.stringify({ ok: false, blocked: false, error: '缺少抖音视频链接参数。' }));
  process.exit(1);
}

const result = await extractDouyinPublicVideo(targetUrl, expectedVideoId, Number(timeoutArg) || 22000);
console.log(JSON.stringify(result));
if (!result.ok) {
  process.exit(1);
}
