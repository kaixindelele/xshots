/* Xshots MAIN-world read-only video observer for X / Twitter (supports legacy & x-web Relay).
 * Passively extracts progressive MP4 video variants from X's own GraphQL/API JSON
 * responses, SSR stream payloads, and React fiber props without modifying any request. */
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
    const type = String(media.type || media.__typename || '').toLowerCase();
    const info = media.video_info || media.videoInfo;
    const rawVariants = Array.isArray(info?.variants) ? info.variants
      : Array.isArray(media.variants) ? media.variants : null;
    if (!rawVariants || !rawVariants.length) return null;
    const isGif = type === 'animated_gif' || type === 'gif';
    if (type && !isGif && !type.includes('video') && !type.includes('media')) return null;

    const seen = new Set();
    const variants = [];
    for (const v of rawVariants) {
      const url = typeof v?.url === 'string' ? v.url : typeof v?.src === 'string' ? v.src : '';
      if (!url || !/^https:\/\/video\.twimg\.com\//i.test(url)) continue;
      const contentType = String(v.content_type || v.contentType || v.type || '').toLowerCase();
      if (contentType && !contentType.includes('mp4')) continue;
      if (!contentType && !/\.mp4(?:[?#]|$)/i.test(url)) continue;
      if (seen.has(url)) continue;
      seen.add(url);
      const { width, height } = parseResolutionFromUrl(url);
      const bitrate = Number(v.bitrate) || 0;
      variants.push({
        url,
        bitrate,
        width,
        height,
        label: qualityLabel(width, height, isGif, bitrate)
      });
    }
    if (!variants.length) return null;
    variants.sort((a, b) => (b.width * b.height - a.width * a.height) || (b.bitrate - a.bitrate));
    return {
      id: String(media.id_str || media.idStr || media.media_key || media.mediaKey || ''),
      isGif,
      durationMs: Number(info?.duration_millis || info?.durationMillis || media.durationMs) || 0,
      poster: typeof media.media_url_https === 'string' ? media.media_url_https
        : typeof media.poster === 'string' ? media.poster : '',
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

  function collectNodeMediaLists(node, legacy) {
    const lists = [];
    if (Array.isArray(node.media_entities2) && node.media_entities2.length) lists.push(node.media_entities2);
    if (Array.isArray(node.media_entities) && node.media_entities.length) lists.push(node.media_entities);
    if (Array.isArray(node.mediaDetails) && node.mediaDetails.length) lists.push(node.mediaDetails);
    if (Array.isArray(legacy?.extended_entities?.media) && legacy.extended_entities.media.length) {
      lists.push(legacy.extended_entities.media);
    }
    if (Array.isArray(legacy?.entities?.media) && legacy.entities.media.length) {
      lists.push(legacy.entities.media);
    }
    // Check unified_card JSON string inside card binding_values
    const bindings = node.card?.legacy?.binding_values || legacy?.card?.legacy?.binding_values;
    if (Array.isArray(bindings)) {
      for (const b of bindings) {
        const str = b?.value?.string_value;
        if (typeof str === 'string' && str.includes('video.twimg.com') && str.startsWith('{')) {
          try {
            const parsed = JSON.parse(str);
            if (parsed?.media_entities && typeof parsed.media_entities === 'object') {
              lists.push(Object.values(parsed.media_entities));
            }
          } catch { /* ignore */ }
        }
      }
    }
    return lists;
  }

  function extractFromObject(root, maxNodes = 30000) {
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
          const item = node[i];
          if (item && typeof item === 'object') stack.push(item);
        }
        continue;
      }

      const legacy = node.legacy && typeof node.legacy === 'object' ? node.legacy : node;
      const tweetId = String(node.rest_id || node.restId || legacy.id_str || node.id_str || '');
      if (tweetId && /^\d+$/.test(tweetId)) {
        const mediaLists = collectNodeMediaLists(node, legacy);
        if (mediaLists.length) {
          const videos = [];
          const seenMedia = new Set();
          for (const list of mediaLists) {
            for (const item of list) {
              const norm = normalizeMediaItem(item);
              if (!norm) continue;
              const dedupKey = norm.id || norm.variants[0]?.url;
              if (dedupKey && seenMedia.has(dedupKey)) continue;
              if (dedupKey) seenMedia.add(dedupKey);
              videos.push(norm);
            }
          }
          if (videos.length) rememberTweetVideos(tweetId, videos);
        }
      }

      // TanStack Router / Relay stream entries sometimes embed JSON strings in `.value`.
      if (typeof node.value === 'string' && node.value.length > 50 &&
          node.value.charCodeAt(0) === 123 &&
          (node.value.includes('video_info') || node.value.includes('video.twimg.com'))) {
        try {
          stack.push(JSON.parse(node.value));
        } catch { /* ignore */ }
      }

      const keys = Object.keys(node);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (k === 'return' || k === 'child' || k === 'sibling' || k === '_owner' || k === 'stateNode' || k === 'window' || k === 'document') continue;
        const val = node[k];
        if (val && typeof val === 'object') stack.push(val);
      }
    }
  }

  function inspectApiText(text) {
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
    return /\/i\/api\/|\/graphql\/|api\.x\.com\/|api\.twitter\.com\//i.test(url);
  }

  // 1. Passive read-only fetch hook
  const nativeFetch = window.fetch;
  if (typeof nativeFetch === 'function') {
    window.fetch = function (...args) {
      const reqUrl = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
      const result = nativeFetch.apply(this, args);
      if (isXApiUrl(reqUrl)) {
        result.then(res => {
          if (res && res.ok) {
            res.clone().text().then(inspectApiText).catch(() => {});
          }
        }).catch(() => {});
      }
      return result;
    };
  }

  // 2. Passive read-only Response.prototype.json / text fallback (covers pre-bound fetch references)
  const nativeRespJson = Response.prototype.json;
  if (typeof nativeRespJson === 'function') {
    Response.prototype.json = function (...args) {
      const url = this?.url || '';
      const p = nativeRespJson.apply(this, args);
      if (isXApiUrl(url)) {
        p.then(data => { if (data && typeof data === 'object') extractFromObject(data); }).catch(() => {});
      }
      return p;
    };
  }

  // 3. Passive read-only XHR hook (supports text & json responseType)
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
          if (this.status >= 200 && this.status < 300) {
            if (!this.responseType || this.responseType === 'text') {
              inspectApiText(this.responseText);
            } else if (this.responseType === 'json' && this.response && typeof this.response === 'object') {
              extractFromObject(this.response);
            }
          }
        } catch {
          // Ignore unreadable responses.
        }
      }, { once: true });
    }
    return xhrSend.apply(this, args);
  };

  // 4. Scan SSR TanStack Router / Relay globals & inline scripts (covers initial SSR page load!)
  function scanSsrData() {
    try {
      if (window.$R && typeof window.$R === 'object') {
        extractFromObject(window.$R, 15000);
      }
    } catch { /* ignore */ }
    try {
      const scripts = document.querySelectorAll('script:not([src])');
      for (const s of scripts) {
        const txt = s.textContent || '';
        if (!txt.includes('video.twimg.com') && !txt.includes('media_entities2')) continue;
        // Extract JSON string literals containing video_info (e.g. TSR stream `value:"{\"data\":...}"`)
        const re = /value:"(\{\\"data\\":[\s\S]*?\})"/g;
        let m;
        while ((m = re.exec(txt)) !== null) {
          try {
            const unescaped = JSON.parse(`"${m[1]}"`);
            inspectApiText(unescaped);
          } catch { /* ignore */ }
        }
      }
    } catch { /* ignore */ }
  }

  // 5. On-demand React fiber probe (covers both legacy and new x-web <article> & <video> nodes)
  function probeReactFibers(targetTweetId) {
    scanSsrData();
    if (targetTweetId && videoByTweet.has(targetTweetId)) return;

    const nodes = [
      ...document.querySelectorAll('article'),
      ...document.querySelectorAll('video')
    ];
    for (const el of nodes) {
      const propKey = Object.keys(el).find(k =>
        k.startsWith('__reactFiber$') || k.startsWith('__reactProps$') || k.startsWith('__reactInternalInstance$')
      );
      if (!propKey) continue;
      let fiber = el[propKey];
      for (let depth = 0; fiber && depth < 32; depth++) {
        const props = fiber.memoizedProps || fiber.pendingProps || fiber;
        if (props && typeof props === 'object') {
          extractFromObject(props, 4000);
          if (targetTweetId && videoByTweet.has(targetTweetId)) return;
        }
        fiber = fiber.return;
      }
    }
  }

  // Run an initial passive scan once DOM is ready to catch SSR-injected Relay videos.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(scanSsrData, 120), { once: true });
  } else {
    setTimeout(scanSsrData, 120);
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
