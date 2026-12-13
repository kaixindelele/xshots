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

  function showFeedback(message = '') {
    feedback.textContent = message;
    feedback.hidden = !message;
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
      applySiteTheme(urlSite === 'zhihu' ? 'zhihu' : 'x');
      document.body.dataset.demo = 'true';
      setStatus('demo', '交互预览 · X 与知乎共用同一套样式');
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
