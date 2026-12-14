/* Xshots MV3 service worker: safely fetches X & Zhihu CDN images, resolves/downloads X videos, and coordinates clipboard writes. */
'use strict';

const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const IMAGE_TIMEOUT_MS = 12000;
const VIDEO_META_TIMEOUT_MS = 10000;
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

function validateVideoUrl(value) {
  if (typeof value !== 'string' || value.length > 4096) {
    throw new Error('视频地址无效');
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('视频地址无效');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) {
    throw new Error('视频地址无效');
  }
  if (url.hostname !== 'video.twimg.com') {
    throw new Error('仅支持下载 X 官方视频域名（video.twimg.com）的视频');
  }
  if (!/\.mp4$/i.test(url.pathname)) {
    throw new Error('仅支持下载 MP4 格式视频');
  }
  return url.href;
}

function syndicationToken(tweetId) {
  return ((Number(tweetId) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
}

function parseResolutionFromUrl(url) {
  const m = /\/(\d{2,4})x(\d{2,4})\//.exec(url || '');
  if (!m) return { width: 0, height: 0 };
  return { width: Number(m[1]), height: Number(m[2]) };
}

function videoQualityLabel(width, height, isGif, bitrate) {
  if (isGif) return 'GIF (MP4)';
  const shortEdge = Math.min(width || 0, height || 0);
  if (shortEdge >= 1080) return `1080p (${width}×${height})`;
  if (shortEdge >= 720) return `720p (${width}×${height})`;
  if (shortEdge >= 480) return `480p (${width}×${height})`;
  if (shortEdge >= 360) return `360p (${width}×${height})`;
  if (width && height) return `${width}×${height}`;
  if (bitrate) return `${Math.round(bitrate / 1000)} kbps`;
  return '原画 MP4';
}

function extractSyndicationVideos(payload) {
  if (!payload || typeof payload !== 'object') return [];
  const results = [];

  const collectMediaDetails = list => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (!item || (item.type !== 'video' && item.type !== 'animated_gif')) continue;
      const isGif = item.type === 'animated_gif';
      const variants = [];
      const seen = new Set();
      for (const v of item.video_info?.variants || []) {
        const rawUrl = v?.url || v?.src;
        if (typeof rawUrl !== 'string' || !/^https:\/\/video\.twimg\.com\//i.test(rawUrl)) continue;
        const ct = (v.content_type || v.type || '').toLowerCase();
        if (ct && !ct.includes('mp4')) continue;
        if (!ct && !/\.mp4(?:[?#]|$)/i.test(rawUrl)) continue;
        if (seen.has(rawUrl)) continue;
        seen.add(rawUrl);
        const { width, height } = parseResolutionFromUrl(rawUrl);
        const bitrate = Number(v.bitrate) || 0;
        variants.push({
          url: rawUrl,
          bitrate,
          width,
          height,
          label: videoQualityLabel(width, height, isGif, bitrate)
        });
      }
      if (variants.length) {
        variants.sort((a, b) => (b.width * b.height - a.width * a.height) || (b.bitrate - a.bitrate));
        results.push({
          id: String(item.id_str || item.media_key || results.length + 1),
          isGif,
          durationMs: Number(item.video_info?.duration_millis) || 0,
          poster: typeof item.media_url_https === 'string' ? item.media_url_https : '',
          variants
        });
      }
    }
  };

  collectMediaDetails(payload.mediaDetails);

  // Fallback to top-level `video` object if `mediaDetails` was absent.
  if (!results.length && payload.video && Array.isArray(payload.video.variants)) {
    const variants = [];
    const seen = new Set();
    const isGif = payload.video.contentType === 'gif';
    for (const v of payload.video.variants) {
      const rawUrl = v?.src || v?.url;
      if (typeof rawUrl !== 'string' || !/^https:\/\/video\.twimg\.com\//i.test(rawUrl)) continue;
      const ct = (v.type || v.content_type || '').toLowerCase();
      if (ct && !ct.includes('mp4')) continue;
      if (!ct && !/\.mp4(?:[?#]|$)/i.test(rawUrl)) continue;
      if (seen.has(rawUrl)) continue;
      seen.add(rawUrl);
      const { width, height } = parseResolutionFromUrl(rawUrl);
      variants.push({
        url: rawUrl,
        bitrate: 0,
        width,
        height,
        label: videoQualityLabel(width, height, isGif, 0)
      });
    }
    if (variants.length) {
      variants.sort((a, b) => (b.width * b.height - a.width * a.height));
      results.push({
        id: '1',
        isGif,
        durationMs: Number(payload.video.durationMs) || 0,
        poster: typeof payload.video.poster === 'string' ? payload.video.poster : '',
        variants
      });
    }
  }

  // Also check quoted tweet if primary tweet itself has no video.
  if (!results.length && payload.quoted_tweet) {
    return extractSyndicationVideos(payload.quoted_tweet);
  }
  return results;
}

async function resolveXVideo(tweetId) {
  if (typeof tweetId !== 'string' || !/^\d{1,24}$/.test(tweetId)) {
    throw new Error('无法识别这条帖子的 ID。');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), VIDEO_META_TIMEOUT_MS);
  try {
    const token = syndicationToken(tweetId);
    const url = `https://cdn.syndication.twimg.com/tweet-result?id=${tweetId}&lang=zh&token=${encodeURIComponent(token)}`;
    const response = await fetch(url, {
      method: 'GET',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: controller.signal
    });
    if (!response.ok) {
      throw new Error(`暂时无法解析该帖视频（HTTP ${response.status}），请刷新 X 页面后重试。`);
    }
    const payload = await response.json();
    const videos = extractSyndicationVideos(payload);
    return {
      ok: true,
      username: payload?.user?.screen_name || '',
      videos
    };
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('解析视频超时，请重试。');
    throw error;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

function sanitizeFilename(name) {
  const clean = String(name || 'Xshots_video.mp4')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 120);
  return clean.toLowerCase().endsWith('.mp4') ? clean : `${clean}.mp4`;
}

async function downloadXVideo(rawUrl, suggestedFilename) {
  const url = validateVideoUrl(rawUrl);
  const filename = sanitizeFilename(suggestedFilename);
  const downloadId = await chrome.downloads.download({
    url,
    filename,
    conflictAction: 'uniquify',
    saveAs: false
  });
  return { ok: true, downloadId, filename };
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
  if (!message || !['XS_FETCH_IMAGE', 'XS_COPY_PNG', 'XS_RESOLVE_X_VIDEO', 'XS_DOWNLOAD_VIDEO'].includes(message.type)) {
    return false;
  }
  if (!isAuthorizedSender(sender)) {
    sendResponse({ ok: false, error: '消息来源无效' });
    return false;
  }
  (async () => {
    if (message.type === 'XS_COPY_PNG') return xsCopyPng(message.dataUrl);
    if (message.type === 'XS_RESOLVE_X_VIDEO') return resolveXVideo(message.tweetId);
    if (message.type === 'XS_DOWNLOAD_VIDEO') return downloadXVideo(message.url, message.filename);
    const target = validateImageUrl(message.url);
    const dataUrl = await withReadSlot(() => fetchImageWithRetry(target));
    return { ok: true, dataUrl };
  })().then(
    sendResponse,
    error => sendResponse({ ok: false, code: error.code, error: error.message || '操作失败，请重试' })
  );
  return true;
});
