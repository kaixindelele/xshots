/* Shared, dependency-free helpers for Xshots popup and multi-site content scripts. */
(() => {
  'use strict';

  const BACKGROUNDS = ['plain', 'mist', 'midnight'];
  const SCALES = [1, 2, 3];
  const DEFAULTS = Object.freeze({
    background: 'mist',
    scale: 2,
    showMetrics: true,
    showSource: true,
    watermark: ''
  });

  function normalizeSettings(value) {
    const input = value && typeof value === 'object' ? value : {};
    const scale = Number(input.scale);
    return {
      background: BACKGROUNDS.includes(input.background) ? input.background : DEFAULTS.background,
      scale: SCALES.includes(scale) ? scale : DEFAULTS.scale,
      showMetrics: typeof input.showMetrics === 'boolean' ? input.showMetrics : DEFAULTS.showMetrics,
      showSource: typeof input.showSource === 'boolean' ? input.showSource : DEFAULTS.showSource,
      watermark: typeof input.watermark === 'string' ? input.watermark.trim().slice(0, 40) : DEFAULTS.watermark
    };
  }

  function isXHost(hostname) {
    return /^(?:[a-z0-9-]+\.)*(?:x\.com|twitter\.com)$/i.test(hostname || '');
  }

  function isZhihuHost(hostname) {
    return /^(?:www|zhuanlan)\.zhihu\.com$/i.test(hostname || '');
  }

  function detectSite(value) {
    if (!value || typeof value !== 'string') return null;
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:') return null;
      if (isXHost(url.hostname)) return 'x';
      if (isZhihuHost(url.hostname)) return 'zhihu';
      return null;
    } catch {
      return null;
    }
  }

  function parsePostUrl(value) {
    try {
      const url = new URL(value, 'https://x.com');
      if (url.protocol !== 'https:' || !isXHost(url.hostname)) {
        return null;
      }
      const match = url.pathname.match(/^\/([a-zA-Z0-9_]{1,15})\/status(?:es)?\/(\d+)(?:\/|$)/);
      if (match) {
        return {
          username: match[1],
          id: match[2],
          url: `https://x.com/${match[1]}/status/${match[2]}`
        };
      }
      const webMatch = url.pathname.match(/^\/i\/(?:web\/)?status(?:es)?\/(\d+)(?:\/|$)/);
      if (!webMatch) return null;
      return {
        username: 'i',
        id: webMatch[1],
        url: `https://x.com/i/status/${webMatch[1]}`
      };
    } catch {
      return null;
    }
  }

  function parseZhihuUrl(value) {
    if (!value || typeof value !== 'string') return null;
    try {
      const normalized = value.startsWith('//') ? `https:${value}` : value;
      const url = new URL(normalized, 'https://www.zhihu.com');
      if (url.protocol !== 'https:' || !isZhihuHost(url.hostname)) return null;
      let m = url.pathname.match(/^\/question\/(\d+)\/answer\/(\d+)/);
      if (m) return { kind: 'answer', id: m[2], questionId: m[1], url: `https://www.zhihu.com/question/${m[1]}/answer/${m[2]}` };
      m = url.pathname.match(/^\/answer\/(\d+)/);
      if (m) return { kind: 'answer', id: m[1], url: `https://www.zhihu.com/answer/${m[1]}` };
      m = url.pathname.match(/^\/pin\/(\d+)/);
      if (m) return { kind: 'pin', id: m[1], url: `https://www.zhihu.com/pin/${m[1]}` };
      m = url.pathname.match(/^\/p\/(\d+)/);
      if (m) return { kind: 'article', id: m[1], url: `https://zhuanlan.zhihu.com/p/${m[1]}` };
      m = url.pathname.match(/^\/zvideo\/(\d+)/);
      if (m) return { kind: 'zvideo', id: m[1], url: `https://www.zhihu.com/zvideo/${m[1]}` };
      return null;
    } catch {
      return null;
    }
  }

  function captureScale(width, height, requested) {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      throw new Error('内容尺寸无效，请刷新页面后重试。');
    }
    const scale = Math.min(
      requested,
      16384 / width,
      16384 / height,
      Math.sqrt(24000000 / (width * height))
    );
    if (scale < 0.5) throw new Error('这条内容过长，请分段截图或选择更低清晰度。');
    return Math.floor(scale * 100) / 100;
  }

  globalThis.Xshots = Object.freeze({
    DEFAULTS,
    normalizeSettings,
    isXHost,
    isZhihuHost,
    detectSite,
    parsePostUrl,
    parseZhihuUrl,
    captureScale
  });
})();
