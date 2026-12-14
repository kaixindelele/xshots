/* Xshots MAIN-world read-only video observer for X / Twitter.
 * Passively extracts progressive MP4 video variants from X's own GraphQL/API JSON
 * responses and React fiber props without modifying any network request or headers. */
(() => {
  'use strict';
  if (globalThis.__xshotsVideoHookLoaded) return;
  globalThis.__xshotsVideoHookLoaded = true;

  const MAX_CACHE = 300;
  const videoByTweet = new Map(); // tweetId -> { tweetId, videos }

  function parseResolutionFromUrl(url) {
    const m = /\/(\d{2,4})x(\d{2,4})\//.exec(url || '');
    if (!m) return { width: 0, height: 0 };
    return { width: Number(m[1]), height: Number(m[2]) };
  }

  function qualityLabel(width, height, isGif, bitrate) {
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

  function normalizeMediaItem(media) {
    if (!media || typeof media !== 'object') return null;
    const type = media.type;
    if (type !== 'video' && type !== 'animated_gif') return null;
    const info = media.video_info;
    if (!info || !Array.isArray(info.variants)) return null;
    const isGif = type === 'animated_gif';
    const seen = new Set();
    const variants = [];
    for (const v of info.variants) {
      if (!v || typeof v.url !== 'string') continue;
      if (!/^https:\/\/video\.twimg\.com\//i.test(v.url)) continue;
      const contentType = (v.content_type || v.type || '').toLowerCase();
      if (contentType && !contentType.includes('mp4')) continue;
      if (!contentType && !/\.mp4(?:[?#]|$)/i.test(v.url)) continue;
      if (seen.has(v.url)) continue;
      seen.add(v.url);
      const { width, height } = parseResolutionFromUrl(v.url);
      const bitrate = Number(v.bitrate) || 0;
      variants.push({
        url: v.url,
        bitrate,
        width,
        height,
        label: qualityLabel(width, height, isGif, bitrate)
      });
    }
    if (!variants.length) return null;
    variants.sort((a, b) => (b.width * b.height - a.width * a.height) || (b.bitrate - a.bitrate));
    return {
      id: String(media.id_str || media.media_key || ''),
      isGif,
      durationMs: Number(info.duration_millis) || 0,
      poster: typeof media.media_url_https === 'string' ? media.media_url_https : '',
      variants
    };
  }

  function rememberTweetVideos(tweetId, videos) {
    if (!tweetId || !/^\d+$/.test(tweetId) || !videos.length) return;
    if (videoByTweet.has(tweetId)) videoByTweet.delete(tweetId);
    const record = { tweetId, videos };
    videoByTweet.set(tweetId, record);
    if (videoByTweet.size > MAX_CACHE) {
      videoByTweet.delete(videoByTweet.keys().next().value);
    }
    try {
      window.postMessage({ type: 'XS_VIDEO_CAPTURED', tweetId, videos }, location.origin);
    } catch {
      // Ignore cross-origin frame edge cases.
    }
  }

  function extractFromObject(root, maxNodes = 6000) {
    if (!root || typeof root !== 'object') return;
    const stack = [root];
    const visited = new Set();
    let count = 0;

    while (stack.length && count < maxNodes) {
      const node = stack.pop();
      if (!node || typeof node !== 'object' || visited.has(node)) continue;
      visited.add(node);
      count += 1;

      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) {
          if (node[i] && typeof node[i] === 'object') stack.push(node[i]);
        }
        continue;
      }

      // Check standard X GraphQL tweet node (`legacy.extended_entities.media` or direct `extended_entities.media`).
      const legacy = node.legacy && typeof node.legacy === 'object' ? node.legacy : node;
      const tweetId = String(node.rest_id || legacy.id_str || node.id_str || '');
      const mediaList = legacy.extended_entities?.media || legacy.entities?.media;
      if (tweetId && /^\d+$/.test(tweetId) && Array.isArray(mediaList) && mediaList.length) {
        const videos = mediaList.map(normalizeMediaItem).filter(Boolean);
        if (videos.length) rememberTweetVideos(tweetId, videos);
      }

      const keys = Object.keys(node);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (k === 'return' || k === 'child' || k === 'sibling' || k === '_owner' || k === 'stateNode') continue;
        const val = node[k];
        if (val && typeof val === 'object') stack.push(val);
      }
    }
  }

  function inspectApiText(url, text) {
    if (!text || typeof text !== 'string') return;
    if (!text.includes('video_info') && !text.includes('video.twimg.com')) return;
    try {
      extractFromObject(JSON.parse(text));
    } catch {
      // Non-JSON or partial response.
    }
  }

  function isXApiUrl(url) {
    if (typeof url !== 'string') return false;
    return /\/i\/api\/(?:graphql|2|1\.1)\/|api\.x\.com\/|api\.twitter\.com\//i.test(url);
  }

  // Passive read-only fetch hook
  const nativeFetch = window.fetch;
  if (typeof nativeFetch === 'function') {
    window.fetch = function (...args) {
      const reqUrl = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
      const result = nativeFetch.apply(this, args);
      if (isXApiUrl(reqUrl)) {
        result.then(res => {
          if (res && res.ok) {
            res.clone().text().then(text => inspectApiText(reqUrl, text)).catch(() => {});
          }
        }).catch(() => {});
      }
      return result;
    };
  }

  // Passive read-only XHR hook
  const xhrOpen = XMLHttpRequest.prototype.open;
  const xhrSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__xsUrl = typeof url === 'string' ? url : String(url || '');
    return xhrOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    if (isXApiUrl(this.__xsUrl)) {
      this.addEventListener('load', () => {
        try {
          if (this.status >= 200 && this.status < 300 && (!this.responseType || this.responseType === 'text')) {
            inspectApiText(this.__xsUrl, this.responseText);
          }
        } catch {
          // Ignore unreadable responses.
        }
      }, { once: true });
    }
    return xhrSend.apply(this, args);
  };

  // On-demand React fiber probe (covers tabs opened before extension install/reload)
  function probeReactFibers(targetTweetId) {
    const articles = document.querySelectorAll('article[data-testid="tweet"]');
    for (const article of articles) {
      const propKey = Object.keys(article).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactProps$'));
      if (!propKey) continue;
      let fiber = article[propKey];
      for (let depth = 0; fiber && depth < 25; depth++) {
        const props = fiber.memoizedProps || fiber;
        if (props && typeof props === 'object') {
          extractFromObject(props, 800);
          if (targetTweetId && videoByTweet.has(targetTweetId)) return;
        }
        fiber = fiber.return;
      }
    }
  }

  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin) return;
    const data = event.data;
    if (!data || data.type !== 'XS_VIDEO_PROBE_REQ') return;
    const tweetId = String(data.tweetId || '');
    if (tweetId && !videoByTweet.has(tweetId)) {
      probeReactFibers(tweetId);
    }
    const found = tweetId ? videoByTweet.get(tweetId) : null;
    window.postMessage({
      type: 'XS_VIDEO_PROBE_RES',
      reqId: data.reqId,
      tweetId,
      videos: found?.videos || []
    }, location.origin);
  });
})();
