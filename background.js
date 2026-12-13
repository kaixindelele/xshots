/* Xshots MV3 service worker: safely fetches X & Zhihu CDN images and coordinates background clipboard writes. */
'use strict';

const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const IMAGE_TIMEOUT_MS = 12000;
const MAX_ACTIVE_READS = 6;
const MAX_QUEUED_READS = 64;
const MAX_PNG_URL_LENGTH = 32 * 1024 * 1024;

let activeReads = 0;
const readQueue = [];
let clipboardQueue = Promise.resolve();

async function ensureOffscreen() {
  const url = chrome.runtime.getURL('offscreen.html');
  const exists = chrome.runtime.getContexts
    ? (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] })).length > 0
    : (await clients.matchAll()).some(client => client.url === url);
  if (!exists) {
    await chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['CLIPBOARD', 'BLOBS'],
      justification: 'Copy the generated PNG to clipboard even while the browser is in the background.'
    });
  }
}

function xsCopyPng(dataUrl) {
  if (typeof dataUrl !== 'string' || dataUrl.length > MAX_PNG_URL_LENGTH ||
      !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(dataUrl)) {
    return Promise.reject(new Error('截图数据无效或过大，请降低清晰度后重试。'));
  }
  const job = clipboardQueue.then(async () => {
    try {
      await ensureOffscreen();
      const result = await chrome.runtime.sendMessage({
        type: 'XS_OFFSCREEN_COPY',
        target: 'xs-offscreen',
        dataUrl
      });
      if (!result?.ok) throw new Error(result?.error || '写入剪贴板失败，请重试。');
      return { ok: true };
    } finally {
      await chrome.offscreen.closeDocument().catch(() => {});
    }
  });
  clipboardQueue = job.catch(() => {});
  return job;
}

function isAuthorizedSender(sender) {
  if (!sender || sender.id !== chrome.runtime.id || typeof sender.url !== 'string') return false;
  try {
    const url = new URL(sender.url);
    if (url.protocol === 'chrome-extension:') return url.hostname === chrome.runtime.id;
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
    return /(^|\.)(x\.com|twitter\.com)$/i.test(url.hostname) ||
      /^(?:www|zhuanlan)\.zhihu\.com$/i.test(url.hostname);
  } catch {
    return false;
  }
}

function imageError(code, text) {
  return Object.assign(new Error(text), { code });
}

function isZhihuImageHost(url) {
  return /^(?:[a-z0-9-]+\.)*zhimg\.com$/i.test(url.hostname) ||
    url.hostname === 'static.zhihu.com' ||
    (url.hostname === 'www.zhihu.com' && url.pathname === '/equation');
}

function validateImageUrl(value) {
  if (typeof value !== 'string' || value.length > 4096) {
    throw imageError('XS_IMAGE_SOURCE', '图片来源暂不支持直接读取');
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw imageError('XS_IMAGE_URL', '图片地址无效');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) {
    throw imageError('XS_IMAGE_URL', '图片地址无效');
  }

  // X / Twitter official image CDNs
  if (['pbs.twimg.com', 'abs.twimg.com'].includes(url.hostname)) {
    const isFileImage = /\.(?:png|jpe?g|gif|webp|avif|svg)$/i.test(url.pathname);
    const isPublicPath = url.hostname === 'pbs.twimg.com' &&
      /^\/(?:media|profile_images|profile_banners|ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb|card_img|ad_img|semantic_core_img|community_banner_img|list_banner_img)\/.+/i.test(url.pathname);
    if (!isFileImage && !isPublicPath) throw imageError('XS_IMAGE_PATH', '这张 X 图片的地址格式暂不支持');
    return { href: url.href, site: 'x' };
  }

  // Zhihu official image CDNs & equation SVG endpoint
  if (isZhihuImageHost(url)) {
    return { href: url.href, site: 'zhihu' };
  }

  throw imageError('XS_IMAGE_SOURCE', '图片来源暂不支持直接读取');
}

function withReadSlot(task) {
  if (readQueue.length >= MAX_QUEUED_READS) {
    return Promise.reject(new Error('图片请求过多，请稍后重试'));
  }
  return new Promise((resolve, reject) => {
    const run = () => {
      activeReads += 1;
      Promise.resolve().then(task).then(resolve, reject).finally(() => {
        activeReads -= 1;
        const next = readQueue.shift();
        if (next) next();
      });
    };
    if (activeReads < MAX_ACTIVE_READS) run();
    else readQueue.push(run);
  });
}

function bytesToBase64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function sniffImageMime(bytes, fallback) {
  if (bytes.length >= 4) {
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) return 'image/png';
    if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return 'image/jpeg';
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';
    if (bytes.length >= 12 &&
        bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
        bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
      return 'image/webp';
    }
    const head = String.fromCharCode(...bytes.subarray(0, Math.min(64, bytes.length))).trimStart();
    if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'image/svg+xml';
  }
  return fallback;
}

async function fetchImage(target) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), IMAGE_TIMEOUT_MS);
  try {
    const response = await fetch(target.href, {
      method: 'GET',
      cache: 'force-cache',
      credentials: 'omit',
      redirect: target.site === 'zhihu' ? 'follow' : 'error',
      referrerPolicy: 'no-referrer',
      signal: controller.signal
    });
    if (!response.ok) {
      throw Object.assign(imageError('XS_IMAGE_HTTP', `图片服务器返回 HTTP ${response.status}`), { status: response.status });
    }
    if (target.site === 'zhihu') {
      const finalUrl = new URL(response.url || target.href);
      if (!isZhihuImageHost(finalUrl)) {
        throw imageError('XS_IMAGE_SOURCE', '图片来源暂不支持直接读取');
      }
    }
    const headerMime = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const reportedSize = Number(response.headers.get('content-length'));
    if (reportedSize > MAX_IMAGE_BYTES) throw new Error('图片超过 12 MB，请换一条内容重试');
    if (!response.body) throw new Error('图片内容为空');

    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_IMAGE_BYTES) {
          controller.abort();
          await reader.cancel().catch(() => {});
          throw new Error('图片超过 12 MB，请换一条内容重试');
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    if (!total) throw new Error('图片内容为空');
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const mime = /^image\/[a-z0-9.+-]+$/.test(headerMime) ? headerMime : sniffImageMime(bytes, '');
    if (!/^image\/[a-z0-9.+-]+$/.test(mime)) throw new Error('服务器没有返回图片');
    return `data:${mime};base64,${bytesToBase64(bytes)}`;
  } catch (error) {
    if (error.name === 'AbortError') throw imageError('XS_IMAGE_TIMEOUT', '图片加载超时，请重试');
    if (error instanceof TypeError) throw imageError('XS_IMAGE_NETWORK', '图片网络请求失败，请检查网络或插件权限后重试');
    throw error;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function fetchImageWithRetry(target) {
  try {
    return await fetchImage(target);
  } catch (error) {
    const transient = ['XS_IMAGE_NETWORK', 'XS_IMAGE_TIMEOUT'].includes(error.code) ||
      (error.code === 'XS_IMAGE_HTTP' && (error.status === 429 || error.status >= 500));
    if (!transient) throw error;
    await new Promise(resolve => setTimeout(resolve, 250));
    return fetchImage(target);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !['XS_FETCH_IMAGE', 'XS_COPY_PNG'].includes(message.type)) return false;
  if (!isAuthorizedSender(sender)) {
    sendResponse({ ok: false, error: '消息来源无效' });
    return false;
  }
  (async () => {
    if (message.type === 'XS_COPY_PNG') return xsCopyPng(message.dataUrl);
    const target = validateImageUrl(message.url);
    const dataUrl = await withReadSlot(() => fetchImageWithRetry(target));
    return { ok: true, dataUrl };
  })().then(
    sendResponse,
    error => sendResponse({ ok: false, code: error.code, error: error.message || '操作失败，请重试' })
  );
  return true;
});
