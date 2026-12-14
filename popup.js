/* global Xshots, chrome */
(() => {
  'use strict';

  const { DEFAULTS, normalizeSettings, detectSite } = globalThis.Xshots;
  const isExtension = Boolean(globalThis.chrome?.runtime?.id && globalThis.chrome?.storage?.local);
  const form = document.querySelector('#settings-form');
  const exportButton = document.querySelector('#export-button');
  const exportLabel = document.querySelector('#export-label');
  const quickOpen = document.querySelector('#quick-open');
  const statusElement = document.querySelector('#page-status');
  const statusText = document.querySelector('#status-text');
  const feedback = document.querySelector('#feedback');

  // X video download UI elements
  const videoPanel = document.querySelector('#video-panel');
  const videoMeta = document.querySelector('#video-meta');
  const videoProbeBtn = document.querySelector('#video-probe-btn');
  const videoControls = document.querySelector('#video-controls');
  const videoIndexSelect = document.querySelector('#video-index');
  const videoQualitySelect = document.querySelector('#video-quality');
  const videoDownloadBtn = document.querySelector('#video-download-btn');
  const videoDownloadLabel = document.querySelector('#video-download-label');

  const SITE_META = {
    x: {
      name: 'X',
      badge: 'FOR X',
      noun: '帖子',
      handle: '@linjian_design',
      contentHtml: '把值得收藏的想法，<br />装进一张好看的图片。<span class="sample-spark">✳</span>',
      date: '2026年11月12日',
      metrics: '· \u00a0♡ 128 \u00a0 ↗ 36',
      sourceUrl: 'x.com/linjian_design/status/2032000000000000000',
      metricsHint: '点赞、回复与转帖',
      sourceHint: '方便找到原帖'
    },
    zhihu: {
      name: '知乎',
      badge: 'FOR 知乎',
      noun: '回答 / 文章',
      handle: '优秀回答者 · 产品与视觉设计',
      contentHtml: '把值得收藏的回答与神评，<br />装进一张干净好看的卡片。',
      date: '编辑于 2026-12-13',
      metrics: '· \u00a0赞同 1.2 万 · 36 条评论',
      sourceUrl: 'www.zhihu.com/question/…/answer/…',
      metricsHint: '赞同与评论数',
      sourceHint: '附知乎原文链接'
    }
  };

  let settings = normalizeSettings(DEFAULTS);
  let activeTab = null;
  let currentSite = null; // 'x' | 'zhihu' | null
  let mode = 'loading';
  let selectedCount = 0;
  let saveQueue = Promise.resolve();
  let saveFailed = false;
  let detecting = false;

  // X video state
  let videoPost = null;
  let videoList = [];
  let videoProbing = false;

  function showFeedback(message = '') {
    feedback.textContent = message;
    feedback.hidden = !message;
  }

  function formatDuration(ms) {
    const sec = Math.round((Number(ms) || 0) / 1000);
    if (sec <= 0) return '';
    const m = Math.floor(sec / 60);
    const s = String(sec % 60).padStart(2, '0');
    return `${m}:${s}`;
  }

  function applySiteTheme(site) {
    currentSite = site;
    const visualSite = site || 'x';
    const meta = SITE_META[visualSite];
    document.body.dataset.site = site || 'any';
    document.querySelector('#site-badge').textContent = site ? meta.badge : 'X · 知乎';
    document.querySelector('#sample-handle').textContent = meta.handle;
    document.querySelector('#sample-content').innerHTML = meta.contentHtml;
    document.querySelector('#sample-date').textContent = meta.date;
    document.querySelector('#sample-metrics').textContent = meta.metrics;
    document.querySelector('#sample-source-url').textContent = meta.sourceUrl;
    document.querySelector('#sample-mark-x').toggleAttribute('hidden', visualSite !== 'x');
    document.querySelector('#sample-mark-zhihu').toggleAttribute('hidden', visualSite !== 'zhihu');
    document.querySelector('#metrics-hint').textContent = site ? meta.metricsHint : '点赞、赞同与评论数';
    document.querySelector('#source-hint').textContent = site ? meta.sourceHint : '方便找到原帖 / 原文';
    if (site !== 'x') {
      videoPanel.hidden = true;
    }
  }

  function renderSettings() {
    form.elements.background.value = settings.background;
    form.elements.scale.value = String(settings.scale);
    form.elements.showMetrics.checked = settings.showMetrics;
    form.elements.showSource.checked = settings.showSource;
    if (document.activeElement !== form.elements.watermark) {
      form.elements.watermark.value = settings.watermark;
    }
    document.querySelector('#preview').dataset.background = settings.background;
    document.querySelector('#sample-metrics').hidden = !settings.showMetrics;
    const sourceRow = document.querySelector('#sample-source');
    const sourceUrl = document.querySelector('#sample-source-url');
    const watermarkEl = document.querySelector('#sample-watermark');
    if (sourceUrl) sourceUrl.hidden = !settings.showSource;
    if (watermarkEl) {
      watermarkEl.textContent = settings.watermark;
      watermarkEl.hidden = !settings.watermark;
    }
    if (sourceRow) {
      sourceRow.hidden = !settings.showSource && !settings.watermark;
    }
  }

  // ---------- X video panel helpers ----------
  function populateQualitySelect(videoIndex) {
    const video = videoList[videoIndex];
    videoQualitySelect.replaceChildren();
    if (!video || !Array.isArray(video.variants)) return;
    video.variants.forEach((v, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = v.label || `清晰度 ${idx + 1}`;
      videoQualitySelect.append(opt);
    });
    const dur = formatDuration(video.durationMs);
    const metaParts = [];
    if (video.isGif) metaParts.push('GIF');
    else if (dur) metaParts.push(dur);
    if (videoList.length > 1) metaParts.push(`共 ${videoList.length} 个`);
    videoMeta.textContent = metaParts.join(' · ');
  }

  function renderVideoPanel(state, metaText = '') {
    if (currentSite !== 'x') {
      videoPanel.hidden = true;
      return;
    }
    videoPanel.hidden = false;
    videoPanel.dataset.state = state;
    if (state === 'ready' && videoList.length) {
      videoProbeBtn.hidden = true;
      videoControls.hidden = false;
      videoIndexSelect.replaceChildren();
      if (videoList.length > 1) {
        videoList.forEach((v, idx) => {
          const opt = document.createElement('option');
          opt.value = String(idx);
          opt.textContent = `视频 ${idx + 1}`;
          videoIndexSelect.append(opt);
        });
        videoIndexSelect.hidden = false;
      } else {
        videoIndexSelect.hidden = true;
      }
      populateQualitySelect(0);
      videoDownloadBtn.disabled = false;
      videoDownloadLabel.textContent = '下载 MP4';
    } else if (state === 'loading') {
      videoMeta.textContent = metaText || '正在解析视频…';
      videoProbeBtn.hidden = true;
      videoControls.hidden = true;
    } else {
      videoMeta.textContent = metaText || '未检测到视频';
      videoProbeBtn.hidden = false;
      videoProbeBtn.disabled = false;
      videoProbeBtn.textContent = '检测视频';
      videoControls.hidden = true;
    }
  }

  async function probeXVideos({ userInitiated = false } = {}) {
    if (videoProbing || currentSite !== 'x') return;
    if (!isExtension) {
      // Demo preview with sample MP4 options
      videoPost = { id: '2132089000000000000', username: 'linjian_design' };
      videoList = [{
        id: '1',
        isGif: false,
        durationMs: 13000,
        variants: [
          { url: 'https://video.twimg.com/demo/1080.mp4', label: '1080p (1920×1080)' },
          { url: 'https://video.twimg.com/demo/720.mp4', label: '720p (1280×720)' },
          { url: 'https://video.twimg.com/demo/480.mp4', label: '480p (854×480)' }
        ]
      }];
      renderVideoPanel('ready');
      return;
    }
    if (!activeTab?.id) return;
    videoProbing = true;
    renderVideoPanel('loading', '正在解析原画视频…');
    try {
      const response = await chrome.tabs.sendMessage(activeTab.id, { type: 'XS_GET_VIDEOS' });
      if (response?.ok && Array.isArray(response.videos) && response.videos.length) {
        videoPost = response.post || null;
        videoList = response.videos;
        renderVideoPanel('ready');
      } else {
        videoPost = response?.post || null;
        videoList = [];
        renderVideoPanel('idle', '当前帖子无视频');
        if (userInitiated && response?.error) showFeedback(response.error);
      }
    } catch {
      videoList = [];
      renderVideoPanel('idle', '请刷新 X 页面后重试');
      if (userInitiated) showFeedback('页面连接已断开，请刷新 X 页面后重试。');
    } finally {
      videoProbing = false;
    }
  }

  videoIndexSelect.addEventListener('change', () => {
    populateQualitySelect(Number(videoIndexSelect.value) || 0);
  });

  videoProbeBtn.addEventListener('click', () => {
    showFeedback();
    void probeXVideos({ userInitiated: true });
  });

  videoDownloadBtn.addEventListener('click', async () => {
    showFeedback();
    if (!isExtension) {
      showFeedback('这是外观预览。加载到 Chrome 后，在含视频的 X 帖子上即可一键下载原画 MP4。');
      return;
    }
    const vIdx = videoIndexSelect.hidden ? 0 : (Number(videoIndexSelect.value) || 0);
    const qIdx = Number(videoQualitySelect.value) || 0;
    const video = videoList[vIdx];
    const variant = video?.variants?.[qIdx];
    if (!variant?.url) {
      showFeedback('未找到可下载的视频地址，请点击重新检测。');
      return;
    }
    videoDownloadBtn.disabled = true;
    videoDownloadLabel.textContent = '开始下载…';
    try {
      const user = videoPost?.username || 'x';
      const id = videoPost?.id || Date.now();
      const shortQ = variant.height ? `${Math.min(variant.width || variant.height, variant.height)}p` : (video.isGif ? 'gif' : 'mp4');
      const idxSuffix = videoList.length > 1 ? `_${vIdx + 1}` : '';
      const filename = `Xshots_${user}_${id}${idxSuffix}_${shortQ}.mp4`;
      const res = await chrome.runtime.sendMessage({
        type: 'XS_DOWNLOAD_VIDEO',
        url: variant.url,
        filename
      });
      if (!res?.ok) {
        showFeedback(res?.error || '触发下载失败，请重试。');
        videoDownloadLabel.textContent = '下载 MP4';
        return;
      }
      videoDownloadLabel.textContent = '已开始下载 ✓';
      setTimeout(() => {
        videoDownloadLabel.textContent = '下载 MP4';
        videoDownloadBtn.disabled = false;
      }, 1800);
      return;
    } catch {
      showFeedback('下载请求失败，请在扩展页刷新 Xshots 后重试。');
      videoDownloadLabel.textContent = '下载 MP4';
    }
    videoDownloadBtn.disabled = false;
  });

  // ---------- status & page detection ----------
  function readyActionLabel() {
    if (selectedCount > 1) return `合并复制已选 ${selectedCount} 条`;
    return currentSite === 'zhihu' ? '复制当前内容' : '复制当前帖子';
  }

  function setStatus(nextMode, text) {
    mode = nextMode;
    statusText.textContent = text;
    statusElement.dataset.state = nextMode === 'ready' || nextMode === 'demo'
      ? 'ready'
      : nextMode === 'loading' ? 'loading' : 'warning';
    const showQuickOpen = nextMode === 'open';
    exportButton.hidden = showQuickOpen;
    quickOpen.hidden = !showQuickOpen;
    exportButton.disabled = !['ready', 'demo'].includes(nextMode);
    exportLabel.textContent = nextMode === 'loading'
      ? '正在检测页面…'
      : nextMode === 'ready' ? readyActionLabel() : '复制当前内容';
    document.querySelector('.file-type').hidden = showQuickOpen;
  }

  async function detectPage() {
    if (detecting) return;
    if (!isExtension) {
      const urlSite = new URLSearchParams(location.search).get('site');
      const site = urlSite === 'zhihu' ? 'zhihu' : 'x';
      applySiteTheme(site);
      document.body.dataset.demo = 'true';
      setStatus('demo', '交互预览 · X 与知乎共用同一套样式');
      if (site === 'x') void probeXVideos();
      return;
    }
    detecting = true;
    document.querySelector('#refresh-status').disabled = true;
    setStatus('loading', '正在检查当前页面…');
    try {
      [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const site = activeTab?.url ? detectSite(activeTab.url) : null;
      applySiteTheme(site);
      if (!activeTab || !site) {
        selectedCount = 0;
        setStatus('open', '在 X 或知乎页面上即可一键复制');
        return;
      }
      const meta = SITE_META[site];
      let response;
      try {
        response = await chrome.tabs.sendMessage(activeTab.id, { type: 'XS_STATUS' });
      } catch {
        selectedCount = 0;
        if (site === 'x') renderVideoPanel('idle', '请先刷新 X 页面');
        setStatus('unavailable', `请刷新${meta.name}页面，再重新检测`);
        return;
      }
      selectedCount = Number(response?.selectedCount) || 0;
      if (response?.ok && (response.count > 0 || selectedCount > 0)) {
        setStatus('ready', selectedCount > 1
          ? `已多选 ${selectedCount} 条内容 · 点击一键合并复制`
          : `已就绪 · 复制当前最显眼的${meta.noun}`);
      } else {
        setStatus('empty', `还没有找到${meta.noun}，请滚动或稍后重试`);
      }

      if (site === 'x') {
        if (response?.hasVideo) {
          void probeXVideos();
        } else {
          videoList = [];
          renderVideoPanel('idle', '当前帖子无视频');
        }
      }
    } catch {
      selectedCount = 0;
      setStatus('unavailable', '暂时无法读取页面，请重新打开插件');
    } finally {
      detecting = false;
      document.querySelector('#refresh-status').disabled = false;
    }
  }

  function persistSettings() {
    settings = normalizeSettings({
      background: form.elements.background.value,
      scale: Number(form.elements.scale.value),
      showMetrics: form.elements.showMetrics.checked,
      showSource: form.elements.showSource.checked,
      watermark: form.elements.watermark.value
    });
    renderSettings();
    showFeedback();
    if (isExtension) {
      const snapshot = { ...settings };
      saveQueue = saveQueue.then(async () => {
        try {
          await chrome.storage.local.set({ settings: snapshot });
          saveFailed = false;
        } catch {
          saveFailed = true;
          showFeedback('设置暂时未能保存，请重新选择后重试。');
        }
      });
    }
  }

  form.addEventListener('submit', event => event.preventDefault());
  form.addEventListener('change', persistSettings);
  form.elements.watermark.addEventListener('input', () => {
    if (form.elements.watermark.value.length > 40) return;
    persistSettings();
  });

  document.querySelector('#refresh-status').addEventListener('click', () => {
    showFeedback();
    void detectPage();
  });

  document.querySelector('#help-button').addEventListener('click', event => {
    const panel = document.querySelector('#help-panel');
    panel.hidden = !panel.hidden;
    event.currentTarget.setAttribute('aria-expanded', String(!panel.hidden));
  });

  async function openSite(url, label) {
    try {
      await chrome.tabs.create({ url });
      window.close();
    } catch {
      showFeedback(`未能打开${label}，请手动访问 ${url.replace('https://', '')}。`);
    }
  }

  document.querySelector('#open-x').addEventListener('click', () => openSite('https://x.com/', ' X '));
  document.querySelector('#open-zhihu').addEventListener('click', () => openSite('https://www.zhihu.com/', '知乎'));

  exportButton.addEventListener('click', async () => {
    showFeedback();
    if (mode === 'demo') {
      showFeedback('这是外观预览。将 Xshots 加载到 Chrome 后，即可在 X 与知乎一键复制卡片。');
      return;
    }
    if (mode !== 'ready' || !activeTab?.id) return;
    exportButton.disabled = true;
    exportLabel.textContent = '正在复制截图…';
    try {
      await saveQueue;
      if (saveFailed) {
        showFeedback('设置尚未保存，请重新选择后再复制。');
        return;
      }
      const response = await chrome.tabs.sendMessage(activeTab.id, { type: 'XS_EXPORT_VISIBLE' });
      if (!response?.ok) {
        showFeedback(response?.error || '暂时无法复制，请确认内容已加载完成。');
        return;
      }
      window.close();
    } catch {
      const siteName = currentSite === 'zhihu' ? '知乎' : ' X ';
      showFeedback(`页面连接已断开，请刷新${siteName}页面后重试。`);
    } finally {
      exportButton.disabled = false;
      exportLabel.textContent = readyActionLabel();
    }
  });

  async function initialize() {
    if (isExtension) {
      try {
        const saved = await chrome.storage.local.get('settings');
        settings = normalizeSettings(saved.settings);
      } catch {
        showFeedback('暂时无法读取设置，已使用默认样式。');
      }
    }
    renderSettings();
    form.querySelectorAll('fieldset').forEach(fieldset => { fieldset.disabled = false; });
  }

  void Promise.all([initialize(), detectPage()]);
})();
