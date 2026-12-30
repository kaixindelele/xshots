(() => {
  'use strict';
  if (globalThis.__xshotsLoaded) return;
  globalThis.__xshotsLoaded = true;
  const { normalizeSettings, parsePostUrl, captureScale } = globalThis.Xshots;
  const LEGACY_TWEET = 'article[data-testid="tweet"]';

  function isTweetArticle(node) {
    if (!node || node.tagName !== 'ARTICLE') return false;
    if (node.getAttribute('data-testid') === 'tweet') return true;
    const firstClass = typeof node.firstElementChild?.className === 'string'
      ? node.firstElementChild.className : '';
    if (firstClass.includes('@container/post')) return true;
    return Boolean(
      node.querySelector('[data-post-avatar], [data-engagement-action], [data-anchor-to-hovered-child]') ||
      (node.querySelector('a[href*="/status/"]') && node.querySelector('img'))
    );
  }

  function closestTweet(node) {
    let cur = node?.nodeType === 1 ? node : node?.parentElement;
    while (cur) {
      if (cur.tagName === 'ARTICLE' && isTweetArticle(cur)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  function queryTweets(root = document) {
    const legacy = root.querySelectorAll(LEGACY_TWEET);
    if (legacy.length) return [...legacy];
    const out = [];
    for (const art of root.querySelectorAll('article')) {
      if (!isTweetArticle(art)) continue;
      if (closestTweet(art.parentElement)) continue;
      out.push(art);
    }
    return out;
  }

  function findAuthorBlock(article) {
    return ownElements(article, '[data-testid="User-Name"]')[0] ||
      ownElements(article, '[data-anchor-to-hovered-child]')[0] ||
      ownElements(article, '[data-post-avatar]')[0]?.parentElement?.nextElementSibling?.firstElementChild?.firstElementChild ||
      null;
  }

  function findPrimaryEngagementGroup(root) {
    const triggers = [...root.querySelectorAll('[data-engagement-action="reply"], [data-testid="reply"]')]
      .filter(el => !el.closest('[data-testid="quoteTweet"], [data-testid="card.wrapper"]'));
    for (const el of triggers) {
      const grp = el.closest('[role="group"]');
      if (grp && root.contains(grp)) return grp;
    }
    return null;
  }

  function findPostTailNoiseNodes(root) {
    const noise = new Set();
    const author = findAuthorBlock(root);
    const engGroup = findPrimaryEngagementGroup(root);

    // 1. Everything rendered AFTER the tweet's own engagement bar inside <article>
    //    (on logged-in new x-web, this holds the "Relevant / View quotes" bar and
    //     the inline reply composer containing the logged-in user's avatar).
    if (engGroup) {
      for (let cur = engGroup; cur && cur !== root; cur = cur.parentElement) {
        for (let sib = cur.nextElementSibling; sib; sib = sib.nextElementSibling) {
          if (!author || !sib.contains(author)) noise.add(sib);
        }
      }
    }

    // 2. Explicit fallback: any inline reply composer block inside <article>.
    const composerSelector = 'textarea, [contenteditable="true"], [role="textbox"], [data-testid="tweetTextarea_0"], [data-testid="inline_reply_offscreen"], [data-testid="tweetButtonInline"], [data-composing]';
    for (const input of root.querySelectorAll(composerSelector)) {
      let block = input;
      while (block.parentElement && block.parentElement !== root) {
        const parent = block.parentElement;
        if ((author && parent.contains(author)) || (engGroup && parent.contains(engGroup))) break;
        block = parent;
      }
      if (block !== root && (!author || !block.contains(author))) {
        noise.add(block);
      }
    }

    return [...noise];
  }

  function isTweetPhotoImg(img) {
    if (!img || img.tagName !== 'IMG') return false;
    if (img.closest('[data-xs-export], [data-xs-select], [data-testid="Tweet-User-Avatar"], [data-testid^="UserAvatar-Container-"], .x-avatar')) {
      return false;
    }
    const src = imageSource(img);
    if (src && /^https:\/\/pbs\.twimg\.com\/media\//i.test(src)) return true;
    const photoWrap = img.closest('[data-testid="tweetPhoto"]');
    if (photoWrap && !photoWrap.querySelector('video, [data-xs-video]')) return true;
    return false;
  }

  function findPhotoScope(node, root) {
    const legacyQuote = node.closest('[data-testid="quoteTweet"]');
    if (legacyQuote && root.contains(legacyQuote) && legacyQuote !== root) return legacyQuote;
    let cur = node.parentElement;
    while (cur && cur !== root) {
      if (cur.tagName === 'ARTICLE') return cur;
      const dh = cur.getAttribute('data-href');
      if (dh && parsePostUrl(dh)) return cur;
      cur = cur.parentElement;
    }
    return root;
  }

  function findTweetPhotoImages(root, isExcluded = null) {
    const marked = [...root.querySelectorAll('img[data-xs-media-photo="1"]')];
    if (marked.length) return marked;
    const out = [];
    for (const img of root.querySelectorAll('img')) {
      if (isExcluded && isExcluded(img)) continue;
      if (!isTweetPhotoImg(img)) continue;
      if (img.closest('[data-testid="videoPlayer"], [data-testid="videoComponent"], [aria-label="Video"]')) continue;
      out.push(img);
    }
    return out;
  }

  function highResMediaUrl(url) {
    if (typeof url !== 'string' || !/^https:\/\/pbs\.twimg\.com\/media\//i.test(url)) return url;
    try {
      const parsed = new URL(url);
      if (parsed.searchParams.has('name')) {
        const name = (parsed.searchParams.get('name') || '').toLowerCase();
        if (name !== 'orig' && name !== 'large' && name !== '4096x4096') {
          parsed.searchParams.set('name', 'large');
        }
        return parsed.href;
      }
      if (/:(?:small|medium|thumb|360x360|240x240|900x900)$/i.test(parsed.pathname)) {
        parsed.pathname = parsed.pathname.replace(/:[^:]+$/, ':large');
        return parsed.href;
      }
    } catch { /* keep original */ }
    return url;
  }

  function hasNonPhotoContent(container, groupImgs, innerGallery = null) {
    const isOutside = el => !innerGallery || (el !== innerGallery && !innerGallery.contains(el));
    const nonPhotoSelector = '[data-testid="tweetText"], div[dir="auto"][lang], [data-testid="User-Name"], [data-anchor-to-hovered-child], [data-post-avatar], [data-engagement-action], [role="group"], time, [data-testid="quoteTweet"], video, [data-xs-video]';
    for (const el of container.querySelectorAll(nonPhotoSelector)) {
      if (isOutside(el)) return true;
    }
    // Stop before swallowing the tweet's timestamp/status link or nested quote cards,
    // without letting overlay badges/links/Grok buttons inside innerGallery trap climbing.
    for (const a of container.querySelectorAll('a[href*="/status/"]')) {
      if (isOutside(a) && !isSubStatusHref(a.href)) return true;
    }
    for (const el of container.querySelectorAll('[data-href]')) {
      if (isOutside(el) && parsePostUrl(el.getAttribute('data-href'))) return true;
    }
    const imgSet = new Set(groupImgs);
    for (const img of container.querySelectorAll('img')) {
      if (isOutside(img) && !imgSet.has(img)) return true;
    }
    // Stop before swallowing any visible tweet text or timestamp text outside photo overlays / sr-only / ALT / Grok buttons.
    const walker = (container.ownerDocument || document).createTreeWalker(container, NodeFilter.SHOW_TEXT);
    let textNode;
    while ((textNode = walker.nextNode())) {
      const txt = textNode.nodeValue?.trim();
      if (!txt) continue;
      const parent = textNode.parentElement;
      if (!parent || !isOutside(parent)) continue;
      if (parent.closest('.sr-only, a[href*="/photo/"], button, [role="button"], [data-slot="xds-button"], [data-slot="xds-menu-trigger"]')) continue;
      if (/^(?:ALT|GIF|\+\d+|\d+\s*\/\s*\d+)$/i.test(txt)) continue;
      return true;
    }
    return false;
  }
  const FRAME_PADDING = 44;
  const ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 5 10 3h4l1.5 2H20a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><circle cx="12" cy="12.5" r="4" stroke="currentColor" stroke-width="1.7"/></svg>';
  const SELECT_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
  let busy = false;
  let toastHost;
  let toastTimer;
  let dockHost;
  let selectionSeq = 0;
  let fallbackSeq = 0;
  const selectedPosts = new Map();
  const assetCache = new Map();
  const inFlightAssets = new Map();
  const MAX_ASSET_CACHE = 80;

  function cacheAsset(url, dataUrl) {
    if (!url || !dataUrl || url.startsWith('data:')) return;
    if (assetCache.has(url)) assetCache.delete(url);
    assetCache.set(url, dataUrl);
    if (assetCache.size > MAX_ASSET_CACHE) {
      assetCache.delete(assetCache.keys().next().value);
    }
  }

  function isSameOriginReadable(url, img) {
    if (!url) return false;
    if (url.startsWith('blob:') || url.startsWith('data:')) return true;
    if (img?.crossOrigin) return true;
    try {
      return new URL(url, location.href).origin === location.origin;
    } catch {
      return false;
    }
  }

  function fetchRemoteAsset(url) {
    if (assetCache.has(url)) return Promise.resolve(assetCache.get(url));
    if (inFlightAssets.has(url)) return inFlightAssets.get(url);
    const pending = message({ type: 'XS_FETCH_IMAGE', url })
      .then(res => {
        cacheAsset(url, res.dataUrl);
        return res.dataUrl;
      })
      .finally(() => { inFlightAssets.delete(url); });
    inFlightAssets.set(url, pending);
    return pending;
  }

  function prefetchArticleImages(article) {
    if (!article?.isConnected) return;
    const tailNoise = findPostTailNoiseNodes(article);
    const urls = [];
    article.querySelectorAll('img').forEach(img => {
      if (img.closest('[data-xs-export], [data-xs-select]') || tailNoise.some(n => n === img || n.contains(img))) return;
      if (!img.getClientRects().length) return;
      const url = imageSource(img);
      if (url && /^https:\/\/(?:pbs|abs)\.twimg\.com\//i.test(url) &&
          !assetCache.has(url) && !inFlightAssets.has(url)) {
        urls.push(url);
      }
    });
    if (!urls.length) return;
    const queue = urls.slice(0, 12);
    void Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (queue.length) {
        const url = queue.shift();
        await fetchRemoteAsset(url).catch(() => {});
      }
    }));
  }

  function getArticleKey(article) {
    if (article._xsKey) return article._xsKey;
    const post = getPost(article);
    if (post?.url) {
      article._xsKey = post.url;
      return post.url;
    }
    const author = findAuthorBlock(article)?.textContent?.trim() || '';
    const timeAttr = ownElements(article, 'time')[0]?.getAttribute('datetime') ||
      ownElements(article, 'a[id$="-time"], a[data-base-ui-tooltip-trigger][href*="/status/"]')[0]?.textContent?.trim() || '';
    const text = (ownElements(article, '[data-testid="tweetText"]')[0] || ownElements(article, 'div[lang][dir="auto"]')[0])?.textContent?.trim()?.slice(0, 60) || '';
    if (author || timeAttr || text) {
      const key = `fallback:${author}|${timeAttr}|${text}`;
      article._xsKey = key;
      return key;
    }
    article._xsKey = `node:${++fallbackSeq}`;
    return article._xsKey;
  }

  function orderedSelected() {
    for (const entry of selectedPosts.values()) {
      if (entry.article && !entry.article.isConnected) entry.article = null;
      if (entry.article) {
        entry.domY = entry.article.getBoundingClientRect().top + window.scrollY;
      }
    }
    return [...selectedPosts.values()].sort((a, b) =>
      Math.abs(a.domY - b.domY) > 4 ? a.domY - b.domY : a.addedOrder - b.addedOrder
    );
  }

  function ensureDock() {
    if (dockHost?.isConnected) return dockHost;
    dockHost = document.createElement('div');
    dockHost.dataset.xsDockHost = '';
    const root = dockHost.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = ':host{all:initial;position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:2147483646;display:none}div.bar{display:flex;align-items:center;gap:10px;padding:8px 10px 8px 16px;border-radius:999px;background:#1c1f24;border:1px solid rgba(255,255,255,0.14);box-shadow:0 10px 30px rgba(0,0,0,0.3);color:#f7f8fa;font:500 13px/1 system-ui,"Microsoft YaHei",sans-serif;white-space:nowrap}span.count{color:#e7ecf2}button{appearance:none;border:0;border-radius:999px;cursor:pointer;font:600 12px/1 system-ui,"Microsoft YaHei",sans-serif;padding:8px 14px;transition:opacity .14s,background-color .14s}button.clear{background:rgba(255,255,255,0.12);color:#d7dde5}button.clear:hover{background:rgba(255,255,255,0.2)}button.merge{background:#e77748;color:#fff}button.merge:hover{background:#ee8457}button:disabled{opacity:.6;cursor:wait}';
    const bar = document.createElement('div');
    bar.className = 'bar';
    const count = document.createElement('span');
    count.className = 'count';
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'clear';
    clearBtn.textContent = '清空';
    clearBtn.addEventListener('click', () => clearSelection());
    const mergeBtn = document.createElement('button');
    mergeBtn.type = 'button';
    mergeBtn.className = 'merge';
    mergeBtn.textContent = '合并截图';
    mergeBtn.addEventListener('click', () => { void exportSelectedPosts(); });
    bar.append(count, clearBtn, mergeBtn);
    root.append(style, bar);
    dockHost._count = count;
    dockHost._merge = mergeBtn;
    document.documentElement.append(dockHost);
    return dockHost;
  }

  function syncSelectionUI() {
    if (selectedPosts.size === 0) {
      document.querySelectorAll('[data-xs-select][data-xs-selected]').forEach(btn => {
        delete btn.dataset.xsSelected;
        btn.title = '加入多选合并截图';
      });
      if (dockHost && dockHost.style.display !== 'none') dockHost.style.display = 'none';
      return;
    }
    for (const entry of selectedPosts.values()) {
      if (entry.article && !entry.article.isConnected) entry.article = null;
    }
    queryTweets().forEach(article => {
      const entry = selectedPosts.get(getArticleKey(article));
      if (entry) {
        entry.article = article;
        const rect = article.getBoundingClientRect();
        entry.domY = rect.top + window.scrollY;
        if (rect.width >= 100 && rect.height >= 30) {
          entry.width = Math.ceil(rect.width);
          entry.height = Math.ceil(rect.height);
        }
      }
    });
    const ordered = orderedSelected();
    const indexMap = new Map(ordered.map((entry, idx) => [entry.key, idx + 1]));
    document.querySelectorAll('[data-xs-select]').forEach(btn => {
      const article = closestTweet(btn);
      const order = article ? indexMap.get(getArticleKey(article)) : null;
      if (order) {
        const label = String(order);
        const badge = btn._xsBadge || btn.querySelector('[data-xs-badge]');
        if (badge && badge.textContent !== label) badge.textContent = label;
        if (btn.dataset.xsSelected !== 'true') btn.dataset.xsSelected = 'true';
        const nextTitle = `已选中第 ${label} 条（点击取消）`;
        if (btn.title !== nextTitle) btn.title = nextTitle;
      } else if (btn.hasAttribute('data-xs-selected')) {
        delete btn.dataset.xsSelected;
        btn.title = '加入多选合并截图';
      }
    });
    const dock = ensureDock();
    const countText = `已选 ${ordered.length} 条`;
    const mergeText = ordered.length > 1 ? `合并截图 (${ordered.length})` : '截图并复制';
    if (dock._count.textContent !== countText) dock._count.textContent = countText;
    if (dock._merge.textContent !== mergeText) dock._merge.textContent = mergeText;
    dock._merge.disabled = busy;
    if (dock.style.display !== 'block') dock.style.display = 'block';
  }

  function clearSelection() {
    selectedPosts.clear();
    syncSelectionUI();
  }

  function captureLightweightSnapshot(article, entry) {
    const run = () => {
      if (!selectedPosts.has(entry.key) || !article.isConnected) return;
      const rect = article.getBoundingClientRect();
      if (rect.width >= 100 && rect.height >= 30) {
        entry.width = Math.ceil(rect.width);
        entry.height = Math.ceil(rect.height);
      }
      entry.background = effectiveBackground(article);
      const snapshot = article.cloneNode(true);
      findPostTailNoiseNodes(snapshot).forEach(node => node.remove());
      snapshot.querySelectorAll('[data-xs-export], [data-xs-select], script, iframe').forEach(node => node.remove());
      snapshot.querySelectorAll('video').forEach(video => {
        const ph = document.createElement('div');
        if (video.poster) {
          const img = document.createElement('img');
          img.src = video.poster;
          img.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block;';
          ph.append(img);
        }
        video.replaceWith(ph);
      });
      entry.snapshot = snapshot;
    };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 250 });
    else setTimeout(run, 16);
  }

  function toggleSelect(article) {
    const key = getArticleKey(article);
    if (selectedPosts.has(key)) {
      selectedPosts.delete(key);
    } else {
      const rect = article.getBoundingClientRect();
      const entry = {
        key,
        article,
        snapshot: null,
        background: '#ffffff',
        post: getPost(article) || parsePostUrl(location.href),
        domY: rect.top + window.scrollY,
        addedOrder: ++selectionSeq,
        width: Math.ceil(rect.width) || 600,
        height: Math.ceil(rect.height) || 200
      };
      selectedPosts.set(key, entry);
      captureLightweightSnapshot(article, entry);
      prefetchArticleImages(article);
    }
    syncSelectionUI();
  }

  function toast(message, error = false, duration = 5000) {
    if (!toastHost?.isConnected) {
      toastHost = document.createElement('div');
      toastHost.dataset.xsToastHost = '';
      const root = toastHost.attachShadow({ mode: 'closed' });
      const style = document.createElement('style');
      style.textContent = ':host{all:initial;position:fixed;bottom:28px;left:50%;transform:translateX(-50%);z-index:2147483647;max-width:calc(100vw - 32px);pointer-events:none}div{box-sizing:border-box;padding:14px 20px;border:1px solid #41433f;border-radius:14px;background:#242823;color:#faf9f6;font:500 14px/1.6 system-ui,"Microsoft YaHei",sans-serif;box-shadow:0 8px 32px #0003;max-width:540px}div[data-error]{background:#552d24;border-color:#99573f}';
      const text = document.createElement('div');
      text.setAttribute('role', 'status');
      text.setAttribute('aria-live', 'polite');
      root.append(style, text);
      toastHost._text = text;
      document.documentElement.append(toastHost);
    }
    toastHost._text.textContent = message;
    toastHost._text.toggleAttribute('data-error', error);
    toastHost.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastHost.style.display = 'none'; }, duration);
  }

  async function message(payload) {
    try {
      const result = await chrome.runtime.sendMessage(payload);
      if (!result?.ok) throw Object.assign(new Error(result?.error || '插件未能完成操作，请重试。'), { code: result?.code });
      return result;
    } catch (error) {
      if (/Extension context invalidated|Receiving end does not exist/i.test(error.message)) {
        throw new Error('插件已更新，请刷新 X 页面后再试。');
      }
      throw error;
    }
  }

  function ownElements(article, selector) {
    return [...article.querySelectorAll(selector)].filter(node => closestTweet(node) === article);
  }

  function isSubStatusHref(href) {
    return /\/status(?:es)?\/\d+\/(?:photo|video|analytics|likes|retweets|quotes|hidden)\b/i.test(href || '');
  }

  function isInQuoteOrCard(node, article) {
    if (!node) return false;
    if (node.closest('[data-testid="card.wrapper"], [data-testid="quoteTweet"], div[role="link"]')) return true;
    // In new x-web, embedded quote cards may carry a nested data-href inside the article.
    let cur = node.parentElement;
    while (cur && cur !== article) {
      const dh = cur.getAttribute('data-href');
      if (dh && parsePostUrl(dh)) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function getPost(article) {
    // 1. Legacy User-Name header status link
    const legacyAuthor = ownElements(article, '[data-testid="User-Name"]')[0];
    for (const anchor of legacyAuthor?.querySelectorAll('a[href]') || []) {
      const parsed = parsePostUrl(anchor.href);
      if (parsed && !isSubStatusHref(anchor.href)) return parsed;
    }

    // 2. New x-web: parent card wrapper often holds data-href="/user/status/<id>"
    for (let p = article.parentElement, depth = 0; p && depth < 3; p = p.parentElement, depth++) {
      const dh = p.getAttribute('data-href');
      if (dh) {
        const parsed = parsePostUrl(dh);
        if (parsed) return parsed;
      }
      if (p.querySelectorAll('article').length > 1) break;
    }

    // 3. Legacy <time> inside a status anchor
    for (const time of ownElements(article, 'time')) {
      if (isInQuoteOrCard(time, article)) continue;
      const anchor = time.closest('a[href]');
      const parsed = parsePostUrl(anchor?.href);
      if (parsed && !isSubStatusHref(anchor?.href)) return parsed;
    }

    // 4. New x-web timestamp anchor: <a id="...-time" data-base-ui-tooltip-trigger="" href="/user/status/<id>">
    const statusAnchors = ownElements(article, 'a[href*="/status/"]');
    for (const anchor of statusAnchors) {
      if (isInQuoteOrCard(anchor, article)) continue;
      if (isSubStatusHref(anchor.href)) continue;
      if (anchor.id?.endsWith('-time') || anchor.hasAttribute('data-base-ui-tooltip-trigger') || anchor.getAttribute('aria-current') === 'page') {
        const parsed = parsePostUrl(anchor.href);
        if (parsed) return parsed;
      }
    }
    for (const anchor of statusAnchors) {
      if (isInQuoteOrCard(anchor, article)) continue;
      if (isSubStatusHref(anchor.href)) continue;
      const parsed = parsePostUrl(anchor.href);
      if (parsed) return parsed;
    }

    // 5. Detail page focal tweet fallback
    const route = parsePostUrl(location.href);
    const author = findAuthorBlock(article);
    const profilePath = author?.querySelector('a[href]')?.getAttribute('href') || '';
    const cleanProfile = profilePath.replace(/^https:\/\/(?:www\.)?(?:x|twitter)\.com/, '').replace(/\/$/, '').toLowerCase();
    if (route && (cleanProfile === `/${route.username.toLowerCase()}` || (article.getAttribute('role') !== 'none' && queryTweets()[0] === article))) {
      return route;
    }

    // 6. Final fallback: accept photo/video status links belonging directly to this article
    for (const anchor of statusAnchors) {
      if (isInQuoteOrCard(anchor, article)) continue;
      const parsed = parsePostUrl(anchor.href);
      if (parsed) return parsed;
    }
    return null;
  }

  function attachToolbar(row, slot, button, selectBtn) {
    if (button._xsToolbar && button._xsToolbar !== row) delete button._xsToolbar.dataset.xsToolbar;
    if (!row.hasAttribute('data-xs-toolbar')) row.dataset.xsToolbar = '';
    button._xsToolbar = row;
    if (button.hasAttribute('data-xs-floating')) {
      delete button.dataset.xsFloating;
      button.style.removeProperty('top');
      button.style.removeProperty('left');
    }
    if (button.parentElement !== row || button.nextElementSibling !== slot) row.insertBefore(button, slot);
    if (selectBtn) {
      if (selectBtn.hasAttribute('data-xs-floating')) {
        delete selectBtn.dataset.xsFloating;
        selectBtn.style.removeProperty('top');
        selectBtn.style.removeProperty('left');
      }
      if (selectBtn.parentElement !== row || selectBtn.nextElementSibling !== button) row.insertBefore(selectBtn, button);
    }
  }

  function placeExportButton(article, button, selectBtn) {
    const author = findAuthorBlock(article);
    if (!author) return false;
    const authorBox = author.getBoundingClientRect();
    if (!authorBox.width || !authorBox.height) return false;
    const articleBox = article.getBoundingClientRect();
    // Anchor strictly to the top-right header action group (never picking up
    // left-side controls on the next line such as "Show original" / translation settings).
    const headerMinLeft = Math.max(authorBox.left + 80, articleBox.left + articleBox.width * 0.52);
    const headerCenterY = authorBox.top + Math.min(authorBox.height, 36) / 2;
    const headerMaxTop = Math.max(authorBox.bottom - 2, headerCenterY + 12);

    const isHeaderControl = ({ node, box }) =>
      box.width > 0 && box.height > 0 &&
      box.width <= 64 && box.height <= 48 &&
      box.left >= headerMinLeft &&
      box.top >= authorBox.top - 14 &&
      box.top <= headerMaxTop &&
      Math.abs(box.top + box.height / 2 - headerCenterY) <= 22 &&
      !node.closest('[data-xs-export], [data-xs-select], [data-testid="quoteTweet"], [data-testid="card.wrapper"], [data-engagement-action], [role="group"]');

    const allCandidates = ownElements(article, 'button, [role="button"], [data-testid="caret"]')
      .filter(node => !author.contains(node))
      .map(node => ({ node, box: node.getBoundingClientRect() }))
      .filter(isHeaderControl);

    // Prefer the right-most More / caret menu trigger as the reliable header anchor.
    const menuTrigger = [...allCandidates]
      .filter(({ node }) =>
        node.matches('[data-slot="xds-menu-trigger"], [data-testid="caret"], [aria-label="More"], [aria-label="更多"]'))
      .sort((a, b) => b.box.left - a.box.left)[0];

    const controls = allCandidates.sort((a, b) => a.box.left - b.box.left);
    const anchor = menuTrigger || controls[controls.length - 1];

    if (anchor) {
      // Walk up from the right-most header control (e.g. More "...") to find its
      // dedicated top-right flex-row toolbar (which may also hold Grok on its left).
      for (let row = anchor.node.parentElement; row && row !== article; row = row.parentElement) {
        if (row.contains(author)) break;
        const style = getComputedStyle(row);
        if (style.display.includes('flex') && style.flexDirection === 'row' &&
            !row.matches('button, [role="button"], a') &&
            !row.querySelector('[data-testid="tweetText"], [data-testid="tweetPhoto"], [data-testid="quoteTweet"], [data-testid="reply"], [data-engagement-action]')) {
          const rowControls = controls.filter(c => row.contains(c.node));
          const firstInRow = rowControls[0]?.node || anchor.node;
          let slot = firstInRow;
          while (slot.parentElement && slot.parentElement !== row) slot = slot.parentElement;
          if (slot.parentElement === row) {
            attachToolbar(row, slot, button, selectBtn);
            return true;
          }
        }
      }
      // Single-control comment headers (e.g., only caret "..." without Grok) wrap
      // the button in a column-flex View. Convert that wrapper into a row toolbar
      // instead of falling back to absolute floating coordinates.
      const singleWrap = anchor.node.parentElement;
      if (singleWrap && singleWrap !== article && !singleWrap.contains(author) &&
          !singleWrap.matches('button, [role="button"], a') &&
          !singleWrap.querySelector('[data-testid="tweetText"], [data-testid="tweetPhoto"], [data-testid="quoteTweet"], [data-testid="reply"], [data-engagement-action]')) {
        attachToolbar(singleWrap, anchor.node, button, selectBtn);
        return true;
      }
    }

    // Keep a top-right button even while native actions are absent or use a
    // different layout. Never fall back to the bottom interaction bar.
    const first = controls[0];
    const box = articleBox;
    if (button._xsToolbar) {
      delete button._xsToolbar.dataset.xsToolbar;
      button._xsToolbar = null;
    }
    if (getComputedStyle(article).position === 'static') article.dataset.xsPositioned = '';
    const left = first ? first.box.left - box.left - 38 : box.width - 50;
    const top = first ? first.box.top + first.box.height / 2 - box.top - 17 : authorBox.top - box.top;
    button.dataset.xsFloating = '';
    button.style.setProperty('left', `${Math.max(0, left - article.clientLeft)}px`, 'important');
    button.style.setProperty('top', `${Math.max(0, top - article.clientTop)}px`, 'important');
    if (button.parentElement !== article) article.append(button);
    if (selectBtn) {
      selectBtn.dataset.xsFloating = '';
      selectBtn.style.setProperty('left', `${Math.max(0, left - 34 - article.clientLeft)}px`, 'important');
      selectBtn.style.setProperty('top', `${Math.max(0, top + 3 - article.clientTop)}px`, 'important');
      if (selectBtn.parentElement !== article) article.append(selectBtn);
    }
    return true;
  }

  function stopCardEvent(event) {
    event.stopPropagation();
  }

  function addButtons(forceRelayout = false) {
    queryTweets().forEach(article => {
      let button = ownElements(article, '[data-xs-export]')[0];
      if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        button.dataset.xsExport = '';
        button.title = '用 Xshots 复制帖子截图';
        button.setAttribute('aria-label', '复制帖子截图');
        button.innerHTML = ICON;
        for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
          button.addEventListener(type, stopCardEvent);
        }
        button.addEventListener('pointerenter', () => prefetchArticleImages(article), { passive: true });
        button.addEventListener('click', event => {
          event.preventDefault();
          event.stopPropagation();
          exportPost(article, button);
        });
      }
      let selectBtn = ownElements(article, '[data-xs-select]')[0];
      if (!selectBtn) {
        selectBtn = document.createElement('button');
        selectBtn.type = 'button';
        selectBtn.dataset.xsSelect = '';
        selectBtn.title = '加入多选合并截图';
        selectBtn.setAttribute('aria-label', '加入多选合并截图');
        selectBtn.innerHTML = `${SELECT_ICON}<span data-xs-badge></span>`;
        selectBtn._xsBadge = selectBtn.querySelector('[data-xs-badge]');
        for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
          selectBtn.addEventListener(type, stopCardEvent);
        }
        selectBtn.addEventListener('click', event => {
          event.preventDefault();
          event.stopPropagation();
          toggleSelect(article);
        });
      }
      // Fast-path: skip expensive layout measurements if buttons are already
      // mounted inside this tweet's live header toolbar.
      if (!forceRelayout &&
          !button.hasAttribute('data-xs-floating') &&
          button._xsToolbar?.isConnected &&
          button.parentElement === button._xsToolbar &&
          selectBtn.parentElement === button._xsToolbar &&
          selectBtn.nextElementSibling === button) {
        return;
      }
      placeExportButton(article, button, selectBtn);
    });
    syncSelectionUI();
  }

  let bgColorCtx;
  function resolveOpaqueColor(raw) {
    if (!raw || raw === 'transparent') return null;
    if (/^rgb\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*\)$/i.test(raw)) return raw;
    try {
      if (!bgColorCtx) {
        const c = document.createElement('canvas');
        c.width = 1; c.height = 1;
        bgColorCtx = c.getContext('2d', { willReadFrequently: true });
      }
      bgColorCtx.clearRect(0, 0, 1, 1);
      bgColorCtx.fillStyle = 'rgba(0,0,0,0)';
      bgColorCtx.fillStyle = raw;
      bgColorCtx.fillRect(0, 0, 1, 1);
      const d = bgColorCtx.getImageData(0, 0, 1, 1).data;
      if (d[3] >= 250) return `rgb(${d[0]}, ${d[1]}, ${d[2]})`;
    } catch { /* ignore */ }
    return null;
  }

  function effectiveBackground(element) {
    for (let node = element; node; node = node.parentElement) {
      const solid = resolveOpaqueColor(getComputedStyle(node).backgroundColor);
      // Ignore translucent hover overlays; using them as the render backdrop
      // composites the tint twice and creates a muddy, hard-edged card.
      if (solid) return solid;
    }
    return document.documentElement?.getAttribute('data-theme') === 'dark' ? '#000000' : '#ffffff';
  }

  function imageUrls(value) {
    return [...value.matchAll(/url\(["']?([^"')]+)["']?\)/g)].map(match => match[1]);
  }

  function imageSource(img) {
    // img.src resolves an empty src attribute to the page URL. That URL is not
    // an image and must never be sent to the CDN image reader.
    const direct = img.currentSrc || (img.getAttribute('src')?.trim() ? img.src : '');
    if (direct) return direct;
    const srcset = img.getAttribute('srcset')?.trim();
    if (!srcset) return '';
    const candidates = srcset.split(',').map(part => {
      const tokens = part.trim().split(/\s+/);
      const url = tokens[0] || '';
      const desc = tokens[1] || '';
      const weight = desc.endsWith('w') ? parseFloat(desc) : desc.endsWith('x') ? parseFloat(desc) * 1000 : 1;
      return { url, weight: Number.isFinite(weight) ? weight : 1 };
    }).filter(c => c.url);
    candidates.sort((a, b) => b.weight - a.weight);
    return candidates[0]?.url || '';
  }

  function readableImage(img) {
    if (!img?.complete || !img.naturalWidth || !img.naturalHeight ||
        img.naturalWidth * img.naturalHeight > 24000000 ||
        img.naturalWidth > 16384 || img.naturalHeight > 16384) return null;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext('2d').drawImage(img, 0, 0);
      return canvas.toDataURL('image/webp', 0.96);
    } catch { return null; } // Respect canvas cross-origin protection.
  }

  async function collectAssets(article, cleanup) {
    const tailNoise = findPostTailNoiseNodes(article);
    const isTailNoise = node => tailNoise.some(n => n === node || n.contains(node));
    const nodes = [article, ...article.querySelectorAll('*')];
    const entries = [];
    const assets = new Map();
    const imageNodes = new Map();
    const assetKinds = new Map();
    const videoFrames = new Map();
    const avatars = [];
    const token = `xs${Date.now().toString(36)}`;
    // X avatars use several overlapping circular layers (legacy) or .x-avatar wrappers (new x-web).
    // Flatten those layers in the capture clone so html2canvas renders crisp rounded avatars.
    for (const root of article.querySelectorAll('[data-testid="Tweet-User-Avatar"], [data-testid^="UserAvatar-Container-"], .x-avatar')) {
      if (isTailNoise(root)) continue;
      const img = root.querySelector('img');
      if (!img || !img.clientWidth || !img.clientHeight || !imageSource(img)) continue;
      const isNewXAvatar = root.classList.contains('x-avatar');
      if (!isNewXAvatar && getComputedStyle(img).opacity !== '0' && ![...root.querySelectorAll('*')].some(node => getComputedStyle(node).backgroundImage !== 'none')) continue;
      let surface = isNewXAvatar ? root : img;
      let radius = getComputedStyle(isNewXAvatar ? root : img).borderTopLeftRadius;
      if (!isNewXAvatar) {
        for (let parent = img.parentElement; parent && root.contains(parent); parent = parent.parentElement) {
          const box = parent.getBoundingClientRect();
          if (Math.abs(box.width - img.clientWidth) > 4 || Math.abs(box.height - img.clientHeight) > 4) break;
          surface = parent;
          const value = getComputedStyle(parent).borderTopLeftRadius;
          if (parseFloat(value) > 0) radius = value;
          if (parent === root) break;
        }
      }
      const id = `${token}-avatar-${avatars.length}`;
      surface.dataset.xsAvatar = id;
      cleanup.push(() => { if (surface.dataset.xsAvatar === id) delete surface.dataset.xsAvatar; });
      const src = imageSource(img);
      assets.set(src, null);
      imageNodes.set(src, img);
      assetKinds.set(src, '头像');
      avatars.push({ id, src, width: img.clientWidth, height: img.clientHeight, radius, fit: 'cover', objectPosition: '50% 50%' });
    }
    const mediaPhotoNodes = new Set();
    const photoGroups = new Map();
    const mediaPhotos = findTweetPhotoImages(article, isTailNoise);
    for (const img of mediaPhotos) {
      const scope = findPhotoScope(img, article);
      if (!photoGroups.has(scope)) photoGroups.set(scope, []);
      photoGroups.get(scope).push(img);
    }
    // Route ALL tweet photos (both single photo AND 2-4 multi-photo galleries) through the
    // direct uncropped high-res ImageBitmap compositor so neither tall/wide single photos
    // nor multi-photo grids can ever be cropped or zoomed by x-web containers or snapshots.
    for (const photos of photoGroups.values()) {
      if (photos.length >= 1) {
        photos.forEach(img => {
          mediaPhotoNodes.add(img);
          img.dataset.xsMediaPhoto = '1';
          cleanup.push(() => { if (img.dataset.xsMediaPhoto === '1') delete img.dataset.xsMediaPhoto; });
        });
      }
    }
    const pendingAssetMarks = [];
    const pendingVideoMarkers = [];
    const fallbackSrcByAsset = new Map();
    for (let index = 0; index < nodes.length; index++) {
      const node = nodes[index];
      if (node.closest('[data-xs-export], [data-xs-select]') || isTailNoise(node)) continue;
      const computed = getComputedStyle(node);
      const isMediaPhotoNode = node instanceof HTMLImageElement && mediaPhotoNodes.has(node);
      if (computed.display === 'none' || (!isMediaPhotoNode && (computed.visibility === 'hidden' || !node.getClientRects().length))) continue;
      const entry = { id: `${token}-${index}` };
      if (node instanceof HTMLImageElement) {
        const rect = node.getBoundingClientRect();
        const rawSrc = imageSource(node);
        const isMediaPhoto = mediaPhotoNodes.has(node);
        const targetSrc = isMediaPhoto ? highResMediaUrl(rawSrc) : rawSrc;
        entry.src = targetSrc;
        entry.fit = computed.objectFit;
        entry.objectPosition = computed.objectPosition;
        entry.width = node.clientWidth || Math.round(rect.width);
        entry.height = node.clientHeight || Math.round(rect.height);
        if (isMediaPhoto) entry.skipFit = true;
        if (entry.src) {
          if (targetSrc !== rawSrc && rawSrc) fallbackSrcByAsset.set(targetSrc, rawSrc);
          assets.set(entry.src, null);
          imageNodes.set(entry.src, node);
          if (!assetKinds.has(entry.src)) assetKinds.set(entry.src,
            node.closest('[data-testid="Tweet-User-Avatar"], [data-testid^="UserAvatar-Container-"], .x-avatar') ? '头像' :
            node.closest('[data-testid="User-Name"], [data-testid="tweetText"], [data-anchor-to-hovered-child]') && entry.width <= 40 && entry.height <= 40 ? '表情' : '配图');
        }
      }
      const background = computed.backgroundImage;
      if (background !== 'none') {
        const urls = imageUrls(background);
        if (urls.length) {
          entry.background = background;
          urls.forEach(url => { assets.set(url, null); if (!assetKinds.has(url)) assetKinds.set(url, '背景图片'); });
        }
      }
      if (node instanceof HTMLVideoElement) {
        entry.video = true;
        entry.width = node.clientWidth;
        entry.height = node.clientHeight;
        entry.videoStyle = [...computed].map(key => `${key}:${computed.getPropertyValue(key)};`).join('');
        entry.fit = computed.objectFit || 'contain';
        entry.objectPosition = computed.objectPosition || '50% 50%';
        // html2canvas replaces videos with canvases without preserving attributes.
        pendingVideoMarkers.push([node, entry.id]);
        if (node.readyState >= 2 && node.videoWidth) {
          try {
            const canvas = document.createElement('canvas');
            const ratio = Math.min(1, 1600 / node.videoWidth);
            canvas.width = Math.round(node.videoWidth * ratio);
            canvas.height = Math.round(node.videoHeight * ratio);
            canvas.getContext('2d').drawImage(node, 0, 0, canvas.width, canvas.height);
            videoFrames.set(entry.id, canvas.toDataURL('image/png'));
          } catch { /* Cross-origin video pixels are protected; the poster is used instead. */ }
        }
        if (!videoFrames.has(entry.id) && node.poster) {
          entry.poster = node.poster;
          assets.set(node.poster, null);
          assetKinds.set(node.poster, '视频封面');
        }
      }
      if (entry.src || entry.background || entry.video) {
        pendingAssetMarks.push([node, entry.id]);
        entries.push(entry);
      }
    }
    // Apply DOM attribute mutations in one batch after style/rect reads to prevent forced reflows.
    for (const [node, id] of pendingVideoMarkers) {
      const marker = document.createElement('span');
      marker.dataset.xsVideo = id;
      marker.style.setProperty('display', 'none', 'important');
      node.before(marker);
      cleanup.push(() => marker.remove());
    }
    for (const [node, id] of pendingAssetMarks) {
      node.dataset.xsAsset = id;
      cleanup.push(() => { if (node.dataset.xsAsset === id) delete node.dataset.xsAsset; });
    }
    const queue = [...assets.keys()];
    let failure;
    await Promise.all(Array.from({ length: Math.min(6, queue.length) }, async () => {
      while (queue.length && !failure) {
        const url = queue.shift();
        if (/^data:image\/(?:png|jpeg|jpg|gif|webp|avif|svg\+xml)[;,]/i.test(url)) { assets.set(url, url); continue; }
        if (assetCache.has(url)) { assets.set(url, assetCache.get(url)); continue; }
        const img = imageNodes.get(url);
        // Only try direct canvas pixel read for same-origin or CORS-enabled images
        // to avoid allocating throwaway 4K canvases for cross-origin pbs.twimg.com images.
        const local = !/\.svg(?:$|\?)/i.test(url) && isSameOriginReadable(url, img) ? readableImage(img) : null;
        if (local) { cacheAsset(url, local); assets.set(url, local); continue; }
        try {
          const dataUrl = await fetchRemoteAsset(url);
          assets.set(url, dataUrl);
        } catch (error) {
          const fallbackUrl = fallbackSrcByAsset.get(url);
          if (fallbackUrl && fallbackUrl !== url) {
            try {
              const fbDataUrl = await fetchRemoteAsset(fallbackUrl);
              assets.set(url, fbDataUrl);
              continue;
            } catch { /* fall through to cached / error */ }
          }
          // A displayed, origin-clean image can still be copied when the CDN
          // refetch fails. Do not bypass CORS or silently omit visible assets.
          const cached = readableImage(img);
          if (cached) { assets.set(url, cached); continue; }
          let reason = error.message;
          if (error.code === 'XS_IMAGE_SOURCE') {
            let host = '';
            try { host = new URL(url).hostname; } catch { /* Invalid source. */ }
            reason = url.startsWith('blob:') ? '本地图片尚未加载完成或无法读取，请刷新页面后重试' :
              `图片来源暂不支持${host ? `（${host}）` : ''}`;
          }
          reason = reason.replace(/[。.!！]+$/, '');
          if (!failure) failure = Object.assign(new Error(`${assetKinds.get(url) || '图片'}读取失败：${reason}。`),
            { code: error.code, assetUrl: url, assetKind: assetKinds.get(url) });
        }
      }
    }));
    if (failure) throw failure;
    return { entries, assets, videoFrames, avatars };
  }

  async function fittedImage(dataUrl, entry, scale) {
    if (!entry.width || !entry.height) return dataUrl;
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    const output = document.createElement('canvas');
    output.width = Math.max(1, Math.round(entry.width * scale));
    output.height = Math.max(1, Math.round(entry.height * scale));
    const ctx = output.getContext('2d');
    if (!['cover', 'contain', 'scale-down', 'none'].includes(entry.fit)) {
      ctx.drawImage(img, 0, 0, output.width, output.height);
      return output.toDataURL('image/webp', 0.96);
    }
    const contain = Math.min(entry.width / img.naturalWidth, entry.height / img.naturalHeight);
    const ratio = entry.fit === 'cover' ? Math.max(entry.width / img.naturalWidth, entry.height / img.naturalHeight) : entry.fit === 'scale-down' ? Math.min(1, contain) : entry.fit === 'none' ? 1 : contain;
    const width = img.naturalWidth * ratio * scale;
    const height = img.naturalHeight * ratio * scale;
    const positions = entry.objectPosition.split(/\s+/);
    const offset = (value, spare) => value?.endsWith('%') ? spare * parseFloat(value) / 100 : value?.endsWith('px') ? parseFloat(value) * scale : spare / 2;
    ctx.drawImage(img, offset(positions[0], output.width - width), offset(positions[1], output.height - height), width, height);
    return output.toDataURL('image/webp', 0.96);
  }

  function estimateArticleHeight(article, width, baseHeight) {
    if (!article) return baseHeight;
    const photoImgs = findTweetPhotoImages(article);
    if (!photoImgs.length) return baseHeight;
    const contentWidth = Math.max(200, width - 44);
    const stackedHeight = photoImgs.reduce((sum, img) => {
      const w = img.naturalWidth || Number(img.getAttribute('width')) || 0;
      const h = img.naturalHeight || Number(img.getAttribute('height')) || 0;
      const ratio = w > 0 && h > 0 ? h / w : 0.75;
      return sum + Math.round(contentWidth * ratio) + 10;
    }, 0);
    return Math.max(baseHeight, baseHeight + stackedHeight);
  }

  async function decodePhotoSource(dataUrl) {
    if (!/^data:image\/svg\+xml/i.test(dataUrl) && typeof createImageBitmap === 'function') {
      try {
        const blob = await (await fetch(dataUrl)).blob();
        const bitmap = await createImageBitmap(blob);
        return { drawable: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
      } catch { /* Fall back to HTMLImageElement below. */ }
    }
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    return { drawable: img, width: img.naturalWidth || 400, height: img.naturalHeight || 300, close: () => {} };
  }

  function lowestCommonAncestor(nodes, limit) {
    let ancestor = nodes[0]?.parentElement;
    while (ancestor && ancestor !== limit) {
      if (nodes.every(node => ancestor.contains(node))) return ancestor;
      ancestor = ancestor.parentElement;
    }
    return limit;
  }

  function buildMultiPhotoSlots(doc, clone, resources, decodedPhotos, fallbackWidth) {
    const entryById = new Map(resources.entries.map(entry => [entry.id, entry]));
    const groups = new Map();
    for (const img of findTweetPhotoImages(clone)) {
      const scope = findPhotoScope(img, clone);
      if (!groups.has(scope)) groups.set(scope, []);
      groups.get(scope).push(img);
    }
    const slots = [];
    for (const [scope, photoImgs] of groups) {
      if (!photoImgs.length) continue;
      const items = photoImgs.map(img => {
        const entry = img?.dataset?.xsAsset ? entryById.get(img.dataset.xsAsset) : null;
        const src = (entry?.src && resources.assets.get(entry.src)) || (img ? imageSource(img) : '');
        const decoded = src ? decodedPhotos.get(src) : null;
        return decoded ? { img, decoded } : null;
      }).filter(Boolean);
      if (!items.length) continue;

      let gallery = lowestCommonAncestor(items.map(i => i.img), scope);
      while (gallery && gallery !== scope && gallery.parentElement && gallery.parentElement !== scope) {
        const parent = gallery.parentElement;
        if (hasNonPhotoContent(parent, photoImgs, gallery)) break;
        gallery = parent;
      }
      if (!gallery || gallery === scope) continue;

      const view = doc.defaultView;
      const unlockAncestor = (anc, forceHeight = false) => {
        const st = view?.getComputedStyle(anc);
        if (!st) return;
        const padBottom = parseFloat(st.paddingBottom) || 0;
        const compHeight = parseFloat(st.height) || 0;
        const isPaddingRatioSpacer = padBottom > 20 && (
          compHeight < 2 ||
          Math.abs(compHeight - padBottom) <= 8 ||
          Boolean(anc.style.paddingBottom)
        );
        const isAbsoluteBox = st.position === 'absolute' || st.position === 'fixed';
        const hasAspectLock = Boolean(st.aspectRatio && st.aspectRatio !== 'auto');
        const hasOverflowClip = ['auto', 'scroll'].includes(st.overflowX) ||
          ['hidden', 'clip', 'auto', 'scroll'].includes(st.overflowY);
        const hasMaxH = Boolean(st.maxHeight && st.maxHeight !== 'none');
        const hasContain = Boolean(st.contain && st.contain !== 'none');
        const isPureMediaWrap = !anc.querySelector('[data-anchor-to-hovered-child], [data-post-avatar], [data-testid="User-Name"], [data-engagement-action], [role="group"]');
        const hasNegBleed = isPureMediaWrap && (parseFloat(st.marginLeft) < -2 || parseFloat(st.marginRight) < -2);
        if (isPaddingRatioSpacer) {
          anc.style.setProperty('height', 'auto', 'important');
          anc.style.setProperty('padding-bottom', '0', 'important');
          anc.style.setProperty('max-height', 'none', 'important');
          anc.style.setProperty('overflow', 'visible', 'important');
        }
        if (isAbsoluteBox) {
          anc.style.setProperty('position', 'relative', 'important');
          anc.style.setProperty('inset', 'auto', 'important');
          anc.style.setProperty('top', 'auto', 'important');
          anc.style.setProperty('right', 'auto', 'important');
          anc.style.setProperty('bottom', 'auto', 'important');
          anc.style.setProperty('left', 'auto', 'important');
          anc.style.setProperty('width', '100%', 'important');
          anc.style.setProperty('height', 'auto', 'important');
          anc.style.setProperty('max-height', 'none', 'important');
          anc.style.setProperty('overflow', 'visible', 'important');
        }
        if (hasNegBleed) {
          anc.style.setProperty('margin-left', '0', 'important');
          anc.style.setProperty('margin-right', '0', 'important');
          anc.style.setProperty('padding-left', '0', 'important');
          anc.style.setProperty('padding-right', '0', 'important');
          anc.style.setProperty('width', '100%', 'important');
          anc.style.setProperty('height', 'auto', 'important');
        }
        if (forceHeight || hasAspectLock || hasOverflowClip || hasMaxH || hasContain ||
            (isPureMediaWrap && (anc.classList?.contains('h-full') || anc.classList?.contains('h-0')))) {
          anc.style.setProperty('aspect-ratio', 'auto', 'important');
          anc.style.setProperty('height', 'auto', 'important');
          anc.style.setProperty('min-height', '0', 'important');
          anc.style.setProperty('max-height', 'none', 'important');
          anc.style.setProperty('flex-basis', 'auto', 'important');
          anc.style.setProperty('contain', 'none', 'important');
          if (anc !== scope) anc.style.setProperty('overflow', 'visible', 'important');
          if (forceHeight && isPureMediaWrap && st.display.includes('grid')) {
            anc.style.setProperty('display', 'block', 'important');
          }
        }
      };

      // Pre-pass: unlock known enclosing carousel/spacer/bleed wrappers before measuring gallery width.
      if (view) {
        for (let anc = gallery.parentElement; anc && anc !== clone; anc = anc.parentElement) {
          unlockAncestor(anc, false);
        }
      }

      gallery.dataset.xsPhotoGallery = '';
      for (const [key, value] of Object.entries({
        position: 'relative',
        inset: 'auto',
        top: 'auto',
        right: 'auto',
        bottom: 'auto',
        left: 'auto',
        display: 'block',
        width: '100%',
        'max-width': '100%',
        height: 'auto',
        'min-height': '0',
        'max-height': 'none',
        'margin-left': '0',
        'margin-right': '0',
        padding: '0',
        'padding-bottom': '0',
        'aspect-ratio': 'auto',
        overflow: 'visible',
        contain: 'none',
        'flex-basis': 'auto',
        'border-radius': '0',
        border: '0'
      })) {
        gallery.style.setProperty(key, value, 'important');
      }

      // Match the exact body text column width so every photo scales proportionally to the text width
      // without carousel bleed overflow or single-photo max-height shrinking.
      const ownTextNode = [...scope.querySelectorAll('div[dir="auto"][lang], [data-testid="tweetText"]')]
        .find(el => findPhotoScope(el, clone) === scope);
      const textRectW = ownTextNode ? Math.round(ownTextNode.getBoundingClientRect().width) : 0;
      const rawGalleryW = Math.round(gallery.getBoundingClientRect().width);
      const scopeStyle = view?.getComputedStyle(scope);
      const scopeInnerW = Math.round(
        scope.getBoundingClientRect().width -
        (parseFloat(scopeStyle?.paddingLeft) || 0) -
        (parseFloat(scopeStyle?.paddingRight) || 0)
      ) || fallbackWidth;
      const maxAllowedW = Math.min(fallbackWidth, scopeInnerW || fallbackWidth);
      const galleryWidth = Math.min(
        maxAllowedW,
        Math.max(rawGalleryW, textRectW >= 160 ? textRectW : 0)
      ) || maxAllowedW;

      const stack = doc.createElement('div');
      stack.dataset.xsPhotoStack = '';
      stack.style.cssText = 'display:flex;flex-direction:column;gap:10px;width:100%;margin:0;padding:0;';
      let expectedStackH = 0;
      for (const item of items) {
        const slotId = `slot-${slots.length}`;
        const targetW = items.length === 1 && item.decoded.width > 0 && item.decoded.width < 320
          ? Math.min(galleryWidth, item.decoded.width)
          : galleryWidth;
        const slotHeight = Math.max(40, Math.round(targetW * (item.decoded.height / item.decoded.width)));
        expectedStackH += slotHeight + (stack.childElementCount ? 10 : 0);
        const slotEl = doc.createElement('div');
        slotEl.dataset.xsPhotoSlot = slotId;
        slotEl.style.cssText = `width:${targetW}px;max-width:100%;height:${slotHeight}px;flex:0 0 auto;border-radius:12px;background:transparent;box-sizing:border-box;`;
        stack.append(slotEl);
        slots.push({ id: slotId, decoded: item.decoded, x: 0, y: 0, w: 0, h: 0 });
      }
      gallery.replaceChildren(stack);

      // Runtime self-verification: if ANY ancestor between gallery and clone still constrains height
      // (fixed px height, flex-basis, grid-template-rows, overflow-clip, contain, absolute, etc.), force-expand it.
      if (view) {
        for (let anc = gallery; anc && anc !== clone; anc = anc.parentElement) {
          if (anc.getBoundingClientRect().height < expectedStackH - 2) {
            unlockAncestor(anc, true);
          }
        }
      }
    }
    if (slots.length) {
      // Aspect-ratio integrity check: if CSS squeezed a slot narrower than targetW, adjust its height to match.
      for (const slot of slots) {
        const el = clone.querySelector(`[data-xs-photo-slot="${slot.id}"]`);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && slot.decoded.width > 0 && slot.decoded.height > 0) {
          const idealH = Math.max(40, Math.round(rect.width * (slot.decoded.height / slot.decoded.width)));
          if (Math.abs(rect.height - idealH) > 2) {
            el.style.setProperty('height', `${idealH}px`, 'important');
          }
        }
      }
      const measureSlots = () => {
        const cloneRect = clone.getBoundingClientRect();
        let maxBottom = 0;
        for (const slot of slots) {
          const el = clone.querySelector(`[data-xs-photo-slot="${slot.id}"]`);
          if (!el) continue;
          const rect = el.getBoundingClientRect();
          slot.x = rect.left - cloneRect.left;
          slot.y = rect.top - cloneRect.top;
          slot.w = rect.width;
          slot.h = rect.height;
          maxBottom = Math.max(maxBottom, slot.y + slot.h);
        }
        return { cloneH: cloneRect.height, maxBottom };
      };
      let metrics = measureSlots();
      if (metrics.cloneH < metrics.maxBottom + 12) {
        // Nuclear safety net: relax every ancestor of every slot up to clone so clone height can never clip any photo.
        for (const slot of slots) {
          const el = clone.querySelector(`[data-xs-photo-slot="${slot.id}"]`);
          for (let anc = el?.parentElement; anc && anc !== clone; anc = anc.parentElement) {
            anc.style.setProperty('position', 'relative', 'important');
            anc.style.setProperty('inset', 'auto', 'important');
            anc.style.setProperty('height', 'auto', 'important');
            anc.style.setProperty('max-height', 'none', 'important');
            anc.style.setProperty('aspect-ratio', 'auto', 'important');
            anc.style.setProperty('overflow', 'visible', 'important');
            anc.style.setProperty('contain', 'none', 'important');
            anc.style.setProperty('flex-basis', 'auto', 'important');
            if (parseFloat(doc.defaultView?.getComputedStyle(anc)?.paddingBottom || '0') > 20) {
              anc.style.setProperty('padding-bottom', '0', 'important');
            }
          }
        }
        metrics = measureSlots();
        if (metrics.cloneH < metrics.maxBottom + 20) {
          clone.style.setProperty('min-height', `${Math.ceil(metrics.maxBottom + 24)}px`, 'important');
          measureSlots();
        }
      }
    }
    return slots;
  }

  async function renderArticle(article, settings, forcedScale) {
    if (!article.isConnected) throw new Error('帖子已移出页面，请滚动回这条帖子后重试。');
    const width = Math.ceil(article.getBoundingClientRect().width);
    const baseHeight = Math.ceil(article.getBoundingClientRect().height);
    if (width < 100 || baseHeight < 30) throw new Error('帖子还未显示完整，请加载后重试。');
    const height = estimateArticleHeight(article, width, baseHeight);
    const padding = settings.background === 'plain' ? 0 : FRAME_PADDING;
    let scale = forcedScale || captureScale(width + padding * 2, height + padding * 2 + 48, settings.scale);
    const background = effectiveBackground(article);
    const articleStyle = getComputedStyle(article);
    const color = articleStyle.color;
    const font = articleStyle.fontFamily;
    const articlePadding = {
      top: Math.max(parseFloat(articleStyle.paddingTop) || 0, 20),
      right: Math.max(parseFloat(articleStyle.paddingRight) || 0, 22),
      bottom: Math.max(parseFloat(articleStyle.paddingBottom) || 0, 20),
      left: Math.max(parseFloat(articleStyle.paddingLeft) || 0, 22)
    };
    const cleanup = [];
    const decodedPhotos = new Map();
    try {
    const resources = await collectAssets(article, cleanup);
    if (!article.isConnected) throw new Error('帖子已移出页面，请滚动回这条帖子后重试。');
    // Decode multi-photo stack images directly to ImageBitmap off-DOM so html2canvas
    // never has to parse, clone, re-decode, or paint giant full-res photos.
    const multiPhotoEntries = resources.entries.filter(e => e.skipFit && e.src);
    const multiPhotoSrcs = [...new Set(
      multiPhotoEntries.map(e => resources.assets.get(e.src)).filter(Boolean)
    )];
    await Promise.all(multiPhotoSrcs.map(async dataUrl => {
      decodedPhotos.set(dataUrl, await decodePhotoSource(dataUrl));
    }));
    // Re-check scale against true decoded full-aspect photo height so tall single or
    // multi-photo tweets never exceed canvas limits.
    if (!forcedScale && multiPhotoEntries.length >= 1) {
      const contentW = Math.max(200, width - articlePadding.left - articlePadding.right);
      const exactStackedH = multiPhotoEntries.reduce((sum, e) => {
        const d = decodedPhotos.get(resources.assets.get(e.src));
        const ratio = d && d.width ? d.height / d.width : 0.75;
        return sum + Math.round(contentW * ratio) + 10;
      }, 0);
      const exactTotalH = Math.max(baseHeight, baseHeight + exactStackedH);
      scale = Math.min(scale, captureScale(width + padding * 2, exactTotalH + padding * 2 + 48, settings.scale));
    }
    let photoSlots = [];
    const canvas = await html2canvas(article, {
      backgroundColor: background,
      scale,
      logging: false,
      useCORS: false,
      allowTaint: false,
      imageTimeout: 15000,
      removeContainer: true,
      ignoreElements: node => {
        const tag = (node.tagName || '').toUpperCase();
        if (tag === 'SCRIPT' || tag === 'NOSCRIPT' || tag === 'IFRAME' || tag === 'OBJECT' || tag === 'EMBED') return true;
        if (tag === 'LINK') {
          const rel = (node.getAttribute?.('rel') || '').trim().toLowerCase();
          const asAttr = (node.getAttribute?.('as') || '').trim().toLowerCase();
          const href = node.getAttribute?.('href') || '';
          if (rel !== 'stylesheet' || asAttr === 'script' || /\.m?js(?:[?#]|$)/i.test(href)) return true;
        }
        return !node.contains(article) && !article.contains(node) && tag !== 'HEAD' && tag !== 'STYLE' && tag !== 'LINK';
      },
      onclone: async (doc, clone) => {
        await Promise.all(resources.entries.map(async entry => {
          if (entry.skipFit) return;
          const marker = entry.video ? clone.querySelector(`[data-xs-video="${entry.id}"]`) : null;
          const node = entry.video ? marker?.nextElementSibling : clone.dataset.xsAsset === entry.id ? clone : clone.querySelector(`[data-xs-asset="${entry.id}"]`);
          if (!node) return;
          if (entry.src) {
            node.removeAttribute('srcset');
            node.removeAttribute('crossorigin');
            node.removeAttribute('width');
            node.removeAttribute('height');
            node.loading = 'eager';
            node.src = await fittedImage(resources.assets.get(entry.src), entry, scale);
            if (entry.width && entry.height) {
              node.style.setProperty('width', `${entry.width}px`, 'important');
              node.style.setProperty('height', `${entry.height}px`, 'important');
              node.style.setProperty('max-width', '100%', 'important');
              node.style.setProperty('min-width', '0', 'important');
              node.style.setProperty('flex-shrink', '0', 'important');
              node.style.setProperty('object-fit', 'fill', 'important');
            }
          }
          if (entry.background) {
            let value = entry.background;
            for (const url of imageUrls(value)) value = value.split(url).join(resources.assets.get(url));
            node.style.setProperty('background-image', value, 'important');
          }
          if (entry.video) {
            const src = resources.videoFrames.get(entry.id) || resources.assets.get(entry.poster);
            const replacement = doc.createElement('div');
            replacement.style.cssText = entry.videoStyle;
            replacement.style.width = `${entry.width || width - 32}px`;
            replacement.style.height = `${entry.height || 240}px`;
            replacement.style.objectFit = 'contain';
            replacement.style.background = '#111';
            replacement.style.display = 'block';
            if (src) {
              replacement.style.backgroundImage = `url("${await fittedImage(src, entry, scale)}")`;
              replacement.style.backgroundSize = '100% 100%';
              replacement.style.backgroundPosition = 'center';
              replacement.style.backgroundRepeat = 'no-repeat';
            }
            else {
              replacement.textContent = '视频 · 无可用封面';
              replacement.style.cssText += ';color:#fff;text-align:center;padding:32px;box-sizing:border-box;';
            }
            node.replaceWith(replacement);
            marker.remove();
          }
        }));
        await Promise.all(resources.avatars.map(async avatar => {
          const surface = clone.querySelector(`[data-xs-avatar="${avatar.id}"]`);
          if (!surface) return;
          const bitmap = new Image();
          bitmap.src = await fittedImage(resources.assets.get(avatar.src), avatar, scale);
          await bitmap.decode();
          const flat = doc.createElement('canvas');
          flat.width = bitmap.naturalWidth;
          flat.height = bitmap.naturalHeight;
          flat.style.cssText = `display:block;width:${avatar.width}px;height:${avatar.height}px;`;
          const context = flat.getContext('2d');
          const radius = avatar.radius.endsWith('%') ? parseFloat(avatar.radius) / 100 * Math.min(flat.width, flat.height) : parseFloat(avatar.radius) * scale;
          context.beginPath();
          context.roundRect(0, 0, flat.width, flat.height, Math.min(radius || 0, flat.width / 2, flat.height / 2));
          context.clip();
          context.drawImage(bitmap, 0, 0);
          if (surface.tagName === 'IMG') {
            // Retain its layout styles, while the bitmap already contains its mask.
            flat.style.cssText = surface.style.cssText + `;display:block;width:${avatar.width}px;height:${avatar.height}px;`;
            flat.className = surface.className;
            surface.replaceWith(flat);
          } else {
            surface.replaceChildren(flat);
            for (const [key, value] of Object.entries({ width: `${avatar.width}px`, height: `${avatar.height}px`, 'min-width': `${avatar.width}px`, 'min-height': `${avatar.height}px`, padding: '0', background: 'transparent', 'border-radius': '0', overflow: 'visible', 'box-shadow': 'none' })) {
              surface.style.setProperty(key, value, 'important');
            }
          }
        }));
        // Expand SVG sprite <use href="#icon-..."> into inline geometry so html2canvas
        // renders verified badges and action icons faithfully on new x-web.
        clone.querySelectorAll('svg').forEach(svg => {
          const uses = [...svg.querySelectorAll('use')];
          if (!uses.length) return;
          const svgBox = svg.getBoundingClientRect();
          const svgStyle = doc.defaultView?.getComputedStyle(svg);
          const pxW = Math.round(svgBox.width) || parseFloat(svgStyle?.width) || 0;
          const pxH = Math.round(svgBox.height) || parseFloat(svgStyle?.height) || 0;
          if (pxW > 0 && pxH > 0) {
            svg.setAttribute('width', String(pxW));
            svg.setAttribute('height', String(pxH));
          }
          if (svgStyle?.color && svg.getAttribute('fill') === 'currentColor') {
            svg.setAttribute('fill', svgStyle.color);
          }
          for (const use of uses) {
            const href = use.getAttribute('href') || use.getAttribute('xlink:href') || '';
            if (!href.startsWith('#')) continue;
            const symbol = document.getElementById(href.slice(1));
            if (!symbol) continue;
            if (!svg.getAttribute('viewBox') && symbol.getAttribute('viewBox')) {
              svg.setAttribute('viewBox', symbol.getAttribute('viewBox'));
            }
            const frag = doc.createDocumentFragment();
            for (const child of symbol.childNodes) {
              frag.append(doc.importNode(child, true));
            }
            use.replaceWith(frag);
          }
        });
        // Strip any trailing logged-in UI inside <article> (sort bar, inline reply composer & user avatar).
        findPostTailNoiseNodes(clone).forEach(node => node.remove());
        // Remove the entire header action toolbar (our buttons + Grok + More in any language)
        // both via [data-xs-toolbar] AND by structural header-row sibling scan (covers snapshots
        // and any wrapper nesting where Grok sits beside More in a sibling wrapper).
        const cloneHeaderAuthor = findAuthorBlock(clone);
        if (cloneHeaderAuthor) {
          for (let hRow = cloneHeaderAuthor.parentElement, d = 0; hRow && hRow !== clone && d < 3; hRow = hRow.parentElement, d++) {
            const kids = [...hRow.children];
            if (kids.length < 2) continue;
            const authorIdx = kids.findIndex(k => k === cloneHeaderAuthor || k.contains(cloneHeaderAuthor));
            if (authorIdx === -1) continue;
            let removedAny = false;
            for (let i = authorIdx + 1; i < kids.length; i++) {
              const sib = kids[i];
              if (sib.querySelector('a[href*="/status/"], time, img, [data-engagement-action], [role="group"]')) continue;
              if (sib.querySelector('button, [role="button"], [data-slot="xds-menu-trigger"], [data-testid="caret"]')) {
                sib.remove();
                removedAny = true;
              }
            }
            if (removedAny) break;
          }
        }
        clone.querySelectorAll('[data-xs-toolbar]').forEach(tb => {
          if (!tb.querySelector('[data-anchor-to-hovered-child], [data-testid="User-Name"], [data-engagement-action], [role="group"]')) {
            tb.remove();
          } else {
            delete tb.dataset.xsToolbar;
          }
        });
        clone.querySelectorAll('[data-xs-export], [data-xs-select], [data-testid="caret"], [data-testid="videoControls"], [data-testid="videoPlayerControls"], button[aria-label*="Grok"], [role="button"][aria-label*="Grok"]').forEach(node => node.remove());
        // Remove new x-web header menu triggers (More / Grok) without touching bottom engagement buttons.
        clone.querySelectorAll('button[data-slot="xds-menu-trigger"]').forEach(btn => {
          if (!btn.closest('[data-engagement-action], [role="group"]')) btn.remove();
        });
        if (!settings.showMetrics) {
          const legacyGroup = clone.querySelector('[data-testid="reply"]')?.closest('[role="group"]');
          legacyGroup?.remove();
          clone.querySelectorAll('[data-engagement-action="reply"]').forEach(el => {
            const grp = el.closest('[role="group"]');
            if (grp) {
              const wrap = grp.parentElement;
              grp.remove();
              if (wrap && wrap !== clone && !wrap.textContent.trim() && !wrap.querySelector('img, svg, canvas')) {
                wrap.remove();
              }
            }
          });
          clone.querySelectorAll('a[href$="/analytics"]').forEach(node => node.remove());
        }
        const stage = doc.createElement('div');
        stage.dataset.xsStage = '';
        stage.style.cssText = `display:block;position:absolute;left:0;top:0;width:${width}px;margin:0;padding:0;`;
        clone.style.setProperty('width', `${width}px`, 'important');
        clone.style.setProperty('max-width', `${width}px`, 'important');
        clone.style.setProperty('height', 'auto', 'important');
        clone.style.setProperty('max-height', 'none', 'important');
        clone.style.setProperty('contain', 'none', 'important');
        clone.style.setProperty('margin', '0', 'important');
        clone.style.setProperty('padding-top', `${articlePadding.top}px`, 'important');
        clone.style.setProperty('padding-right', `${articlePadding.right}px`, 'important');
        clone.style.setProperty('padding-bottom', `${articlePadding.bottom}px`, 'important');
        clone.style.setProperty('padding-left', `${articlePadding.left}px`, 'important');
        clone.style.setProperty('position', 'relative', 'important');
        clone.style.setProperty('transform', 'none', 'important');
        clone.style.setProperty('border', '0', 'important');
        clone.style.setProperty('overflow', 'hidden', 'important');
        clone.style.setProperty('background-color', background, 'important');
        clone.style.setProperty('color', color, 'important');
        clone.style.setProperty('font-family', font, 'important');
        clone.style.setProperty('box-sizing', 'border-box', 'important');
        stage.append(clone);
        doc.body.replaceChildren(stage);
        doc.documentElement.style.cssText = `margin:0;padding:0;height:auto;overflow:visible;background:${background};`;
        doc.body.style.cssText = `margin:0;padding:0;height:auto;overflow:visible;background:${background};`;
        const style = doc.createElement('style');
        style.textContent = '[data-xs-stage] * {animation:none!important;transition:none!important;caret-color:transparent!important;} [data-xs-stage] [data-xs-photo-gallery]::before, [data-xs-stage] [data-xs-photo-gallery]::after {display:none!important;content:none!important;} [data-xs-stage] .x-engagement-pill::before {background:transparent!important;} [data-xs-stage] .x-engagement-pill, [data-xs-stage] .x-engagement-pill > span, [data-xs-stage] .x-animated-count-visual {overflow:visible!important;line-height:1.35!important;} [data-xs-stage] [class*="line-clamp-"] {overflow:visible!important;-webkit-line-clamp:unset!important;line-clamp:unset!important;max-height:none!important;height:auto!important;line-height:1.42!important;} [data-xs-stage] .truncate {overflow:visible!important;line-height:1.38!important;} [data-xs-stage] div[dir="auto"][lang], [data-xs-stage] [data-testid="tweetText"] {overflow:visible!important;max-height:none!important;height:auto!important;padding-bottom:3px!important;} [data-xs-stage] [data-testid="tweetPhoto"], [data-xs-stage] [data-testid="card.wrapper"], [data-xs-stage] [data-testid="quoteTweet"] {max-width:100%!important;overflow:hidden!important;} [data-xs-stage] [role="group"] {max-width:100%!important;box-sizing:border-box!important;}';
        doc.head.append(style);
        // Unclamp any -webkit-box / line-clamp / overflow-hidden pure-text wrappers (especially quoted tweets)
        // so html2canvas never slices the bottom half of CJK characters or truncates quoted lines.
        const view = doc.defaultView;
        if (view) {
          for (const el of clone.querySelectorAll('*')) {
            const st = view.getComputedStyle(el);
            const clamped = (st.webkitLineClamp && st.webkitLineClamp !== 'none') || st.display === '-webkit-box';
            if (clamped) {
              el.style.setProperty('display', el.tagName === 'SPAN' ? 'inline-block' : 'block', 'important');
              el.style.setProperty('overflow', 'visible', 'important');
              el.style.setProperty('-webkit-line-clamp', 'unset', 'important');
              el.style.setProperty('max-height', 'none', 'important');
              el.style.setProperty('height', 'auto', 'important');
              el.style.setProperty('padding-bottom', '3px', 'important');
            }
          }
          for (const txt of clone.querySelectorAll('div[dir="auto"][lang], [data-testid="tweetText"]')) {
            for (let p = txt.parentElement, depth = 0; p && p !== clone && depth < 3; p = p.parentElement, depth++) {
              if (p.querySelector('img, video, canvas, [data-xs-photo-gallery]')) break;
              const pst = view.getComputedStyle(p);
              if (pst.overflow === 'hidden' || pst.overflowY === 'hidden' || (pst.maxHeight && pst.maxHeight !== 'none')) {
                p.style.setProperty('overflow', 'visible', 'important');
                p.style.setProperty('max-height', 'none', 'important');
                p.style.setProperty('height', 'auto', 'important');
                p.style.setProperty('padding-bottom', '3px', 'important');
              }
            }
          }
        }
        // Mount placeholder slots after stage layout is active so getBoundingClientRect is exact.
        photoSlots = buildMultiPhotoSlots(doc, clone, resources, decodedPhotos, width - articlePadding.left - articlePadding.right);
        // Safety fallback: if any skipFit photo was not replaced by buildMultiPhotoSlots, hydrate it cleanly.
        const entryMap = new Map(resources.entries.map(e => [e.id, e]));
        for (const remImg of clone.querySelectorAll('img[data-xs-media-photo="1"]')) {
          const ent = remImg.dataset.xsAsset ? entryMap.get(remImg.dataset.xsAsset) : null;
          const dUrl = ent?.src ? resources.assets.get(ent.src) : null;
          if (dUrl) {
            remImg.removeAttribute('srcset');
            remImg.removeAttribute('width');
            remImg.removeAttribute('height');
            remImg.src = dUrl;
            remImg.style.setProperty('width', '100%', 'important');
            remImg.style.setProperty('height', 'auto', 'important');
            remImg.style.setProperty('object-fit', 'contain', 'important');
          }
        }
        await Promise.all([...clone.querySelectorAll('img')]
          .filter(img => imageSource(img) && img.getClientRects().length && doc.defaultView.getComputedStyle(img).visibility !== 'hidden')
          .map(img => img.decode().catch(() => {})));
      }
    });
    if (!canvas.width || !canvas.height) throw new Error('图片生成失败，请刷新后重试。');
    // Composite full-resolution stacked photos directly onto the card canvas (1ms, zero re-encoding).
    if (photoSlots.length) {
      const ctx = canvas.getContext('2d');
      const radius = 12 * scale;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      for (const slot of photoSlots) {
        if (slot.w <= 0 || slot.h <= 0) continue;
        const x = slot.x * scale;
        const y = slot.y * scale;
        const w = slot.w * scale;
        const h = slot.h * scale;
        ctx.save();
        roundedRect(ctx, x, y, w, h, radius);
        ctx.clip();
        ctx.drawImage(slot.decoded.drawable, x, y, w, h);
        ctx.restore();
        ctx.save();
        roundedRect(ctx, x, y, w, h, radius);
        ctx.lineWidth = Math.max(1, scale);
        ctx.strokeStyle = 'rgba(128, 128, 128, 0.16)';
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
    }
    return { canvas, scale, background, color };
    } finally {
      decodedPhotos.forEach(item => item.close());
      cleanup.forEach(clean => clean());
    }
  }

  function roundedRect(ctx, x, y, width, height, radius) {
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, radius);
  }

  function drawXMark(ctx, x, y, size, color) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size / 24, size / 24);
    ctx.fillStyle = color;
    ctx.fill(new Path2D('M18.9 2H22l-6.8 7.8L23.2 22h-6.3l-5-7.6L5.2 22H2l7.4-8.5L1.8 2h6.5l4.5 6.9L18.9 2Zm-1.1 18h1.7L7.3 3.9H5.5L17.8 20Z'));
    ctx.restore();
  }

  function frameImage(capture, settings, post) {
    const { canvas: card, scale, background } = capture;
    const padding = settings.background === 'plain' ? 0 : Math.round(FRAME_PADDING * scale);
    const footer = settings.showSource ? Math.round((padding ? 48 : 44) * scale) : 0;
    const output = document.createElement('canvas');
    output.width = card.width + padding * 2;
    output.height = card.height + padding * 2 + footer;
    // Check final dimensions too, since clone layout may differ from its source.
    if (output.width > 16384 || output.height > 16384 || output.width * output.height > 27000000) {
      throw new Error('截图尺寸过大，请选择 1× 清晰度或分段导出。');
    }
    const ctx = output.getContext('2d');
    if (!ctx) throw new Error('浏览器无法创建图片，请关闭部分标签页后重试。');
    if (settings.background === 'plain') ctx.fillStyle = background;
    else {
      const gradient = ctx.createLinearGradient(0, 0, output.width, output.height);
      gradient.addColorStop(0, settings.background === 'mist' ? '#faf3ed' : '#253049');
      gradient.addColorStop(0.52, settings.background === 'mist' ? '#f2eef5' : '#1a2237');
      gradient.addColorStop(1, settings.background === 'mist' ? '#e8eef8' : '#111727');
      ctx.fillStyle = gradient;
    }
    ctx.fillRect(0, 0, output.width, output.height);
    const radius = padding ? 18 * scale : 0;
    if (padding) {
      // Broad radial light keeps the backdrop smooth around every card edge.
      const glow = ctx.createRadialGradient(output.width * 0.16, 0, 0,
        output.width * 0.16, 0, Math.max(output.width, output.height) * 0.85);
      glow.addColorStop(0, settings.background === 'mist' ? '#ffffffb8' : '#8da3dc24');
      glow.addColorStop(1, '#ffffff00');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, output.width, output.height);
      const secondaryGlow = ctx.createRadialGradient(output.width * 0.88, output.height, 0,
        output.width * 0.88, output.height, Math.max(output.width, output.height) * 0.65);
      secondaryGlow.addColorStop(0, settings.background === 'mist' ? '#dce7ff55' : '#4a68b81a');
      secondaryGlow.addColorStop(1, '#ffffff00');
      ctx.fillStyle = secondaryGlow;
      ctx.fillRect(0, 0, output.width, output.height);
      ctx.save();
      ctx.shadowColor = settings.background === 'mist' ? '#4a506824' : '#05091470';
      ctx.shadowBlur = 34 * scale;
      ctx.shadowOffsetY = 12 * scale;
      roundedRect(ctx, padding, padding, card.width, card.height, radius);
      ctx.fillStyle = background;
      ctx.fill();
      // A second low-opacity halo softens the immediate edge without blurring text.
      ctx.shadowColor = settings.background === 'mist' ? '#4a506810' : '#0509142e';
      ctx.shadowBlur = 8 * scale;
      ctx.shadowOffsetY = 2 * scale;
      ctx.fill();
      ctx.restore();
    }
    ctx.save();
    roundedRect(ctx, padding, padding, card.width, card.height, radius);
    ctx.clip();
    ctx.drawImage(card, padding, padding);
    ctx.restore();
    if (padding) {
      ctx.save();
      roundedRect(ctx, padding, padding, card.width, card.height, radius);
      ctx.lineWidth = Math.max(1, scale);
      ctx.strokeStyle = settings.background === 'midnight' ? 'rgba(255, 255, 255, 0.10)' : 'rgba(24, 30, 48, 0.06)';
      ctx.stroke();
      ctx.restore();
    }
    if (footer) {
      const footerY = padding + card.height + footer / 2 + (padding ? 4 * scale : 0);
      const insetX = padding ? padding + 4 * scale : 22 * scale;
      if (!padding) {
        ctx.save();
        ctx.strokeStyle = 'rgba(128, 128, 128, 0.16)';
        ctx.lineWidth = Math.max(1, scale);
        ctx.beginPath();
        ctx.moveTo(insetX, padding + card.height + Math.max(1, scale) * 0.5);
        ctx.lineTo(output.width - insetX, padding + card.height + Math.max(1, scale) * 0.5);
        ctx.stroke();
        ctx.restore();
      }
      const ink = settings.background === 'midnight' ? 'rgba(208, 216, 236, 0.78)'
        : settings.background === 'plain' ? capture.color : 'rgba(92, 86, 84, 0.82)';
      const iconSize = 11.5 * scale;
      ctx.save();
      if (settings.background === 'plain') ctx.globalAlpha = 0.58;
      drawXMark(ctx, insetX, footerY - iconSize / 2, iconSize, ink);
      ctx.fillStyle = ink;
      ctx.font = `500 ${11.5 * scale}px system-ui, -apple-system, "Segoe UI", sans-serif`;
      ctx.textBaseline = 'middle';
      const source = post ? post.url.replace('https://', '') : '来源：X · 当前页面';
      const textX = insetX + iconSize + 7 * scale;
      const watermark = card.width >= 340 * scale ? (settings.watermark || '').trim() : '';
      let watermarkWidth = 0;
      if (watermark) {
        ctx.font = `500 ${11 * scale}px system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif`;
        watermarkWidth = Math.min(ctx.measureText(watermark).width, card.width * 0.42);
      }
      ctx.font = `500 ${11.5 * scale}px system-ui, -apple-system, "Segoe UI", sans-serif`;
      const rightEdge = padding ? padding + card.width - 4 * scale : output.width - insetX;
      const maxSourceWidth = rightEdge - textX - (watermarkWidth ? watermarkWidth + 16 * scale : 0);
      ctx.fillText(source, textX, footerY, Math.max(80 * scale, maxSourceWidth));
      if (watermark) {
        ctx.globalAlpha = settings.background === 'midnight' ? 0.56 : settings.background === 'plain' ? 0.52 : 0.62;
        ctx.font = `500 ${11 * scale}px system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif`;
        ctx.textAlign = 'right';
        ctx.fillText(watermark, rightEdge, footerY, card.width * 0.42);
      }
      ctx.restore();
    }
    return output;
  }

  function canvasToPngBlob(canvas) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(blob => {
        if (blob) resolve(blob);
        else reject(new Error('图片编码失败，请关闭部分标签页后重试。'));
      }, 'image/png');
    });
  }

  async function copyPngToClipboard(blob) {
    if (document.hasFocus() && navigator.clipboard?.write && typeof ClipboardItem === 'function') {
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        return;
      } catch {
        // Fall back to offscreen writer when page focus or user activation is unavailable.
      }
    }
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('截图数据读取失败，请重试。'));
      reader.readAsDataURL(blob);
    });
    await message({ type: 'XS_COPY_PNG', dataUrl });
  }

  function hasVisibleShowMore(root) {
    if (!root) return false;
    for (const el of root.querySelectorAll('[data-testid="tweet-text-show-more-link"]')) {
      if (!el.isConnected) return true;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      if (r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden') return true;
    }
    return false;
  }

  async function exportPost(article, button) {
    if (busy) { toast('正在生成截图，请稍候。'); return; }
    busy = true;
    button?.setAttribute('aria-busy', 'true');
    try {
      const hasCollapsed = hasVisibleShowMore(article);
      const stored = await chrome.storage.local.get('settings');
      const settings = normalizeSettings(stored.settings);
      const post = getPost(article);
      if (!post) throw new Error('暂时无法识别这条帖子的来源，请打开帖子详情后重试。');
      toast('正在生成高清截图…', false, 60000);
      const capture = await renderArticle(article, settings);
      const canvas = frameImage(capture, settings, post);
      await copyPngToClipboard(await canvasToPngBlob(canvas));
      const suffix = hasCollapsed ? ' · 含未展开长帖' : (capture.scale < settings.scale ? ' · 长图已自动调整清晰度' : '');
      toast(`已复制到剪切板${suffix || '，可直接粘贴'}`);
    } catch (error) {
      console.warn('[Xshots]', error, error.assetUrl ? { kind: error.assetKind, url: error.assetUrl, code: error.code } : '');
      const text = /Extension context invalidated|Receiving end does not exist/i.test(error?.message)
        ? '插件已更新，请刷新 X 页面后再试。'
        : (error?.message || '截图失败，请刷新页面后重试。');
      toast(text, true, 8000);
    } finally {
      busy = false;
      button?.removeAttribute('aria-busy');
      syncSelectionUI();
    }
  }

  function mergeCaptures(captures) {
    if (captures.length === 1) return captures[0];
    const scale = captures[0].scale;
    const background = captures[0].background;
    const color = captures[0].color;
    const width = Math.max(...captures.map(item => item.canvas.width));
    const height = captures.reduce((sum, item) => sum + item.canvas.height, 0);
    const merged = document.createElement('canvas');
    merged.width = width;
    merged.height = height;
    const ctx = merged.getContext('2d');
    if (!ctx) throw new Error('浏览器无法创建图片，请关闭部分标签页后重试。');
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, height);
    let y = 0;
    const inset = Math.round(22 * scale);
    const lineHeight = Math.max(1, Math.round(scale));
    captures.forEach((item, index) => {
      ctx.drawImage(item.canvas, 0, y);
      if (index > 0) {
        ctx.fillStyle = 'rgba(128, 128, 128, 0.16)';
        ctx.fillRect(inset, y, Math.max(1, width - inset * 2), lineHeight);
      }
      y += item.canvas.height;
    });
    return { canvas: merged, scale, background, color };
  }

  async function renderSnapshot(entry, settings, scale) {
    if (!entry.snapshot) throw new Error('部分已选帖子已滑出页面，请滑回该帖子位置后重试。');
    const host = document.createElement('div');
    host.style.cssText = `position:fixed;left:-99999px;top:0;width:${entry.width}px;background:${entry.background};pointer-events:none;z-index:-1;`;
    host.append(entry.snapshot);
    document.body.append(host);
    try {
      await Promise.all([...entry.snapshot.querySelectorAll('img')].map(img =>
        img.complete ? Promise.resolve() : new Promise(resolve => {
          img.addEventListener('load', resolve, { once: true });
          img.addEventListener('error', resolve, { once: true });
          setTimeout(resolve, 4000);
        })
      ));
      return await renderArticle(entry.snapshot, settings, scale);
    } finally {
      host.remove();
    }
  }

  async function exportSelectedPosts() {
    if (busy) { toast('正在生成截图，请稍候。'); return; }
    const entries = orderedSelected();
    if (!entries.length) { toast('请先点击帖子右上角的「+」选择要合并的帖子或评论。'); return; }
    if (entries.length === 1 && entries[0].article?.isConnected) {
      await exportPost(entries[0].article, entries[0].article.querySelector('[data-xs-export]'));
      clearSelection();
      return;
    }
    busy = true;
    syncSelectionUI();
    try {
      const stored = await chrome.storage.local.get('settings');
      const settings = normalizeSettings(stored.settings);
      let maxWidth = 0;
      let totalHeight = 0;
      let hasCollapsed = false;
      for (const entry of entries) {
        const target = entry.article?.isConnected ? entry.article : entry.snapshot;
        if (hasVisibleShowMore(target)) hasCollapsed = true;
        if (entry.article?.isConnected) {
          const rect = entry.article.getBoundingClientRect();
          entry.width = Math.ceil(rect.width);
          entry.height = Math.ceil(rect.height);
        }
        maxWidth = Math.max(maxWidth, entry.width);
        totalHeight += estimateArticleHeight(target, entry.width, entry.height);
      }
      const padding = settings.background === 'plain' ? 0 : FRAME_PADDING;
      const scale = captureScale(maxWidth + padding * 2, totalHeight + padding * 2 + 48, settings.scale);
      const post = entries.map(entry => entry.post).find(Boolean);
      if (!post) throw new Error('暂时无法识别帖子来源，请打开帖子详情后重试。');
      toast(`正在合并生成 ${entries.length} 条帖子截图…`, false, 60000);
      // Kick off non-blocking concurrent prefetch for any remaining selected posts.
      entries.forEach(entry => {
        if (entry.article?.isConnected) prefetchArticleImages(entry.article);
      });
      const captures = [];
      for (const entry of entries) {
        if (entry.article?.isConnected) {
          captures.push(await renderArticle(entry.article, settings, scale));
        } else {
          captures.push(await renderSnapshot(entry, settings, scale));
        }
      }
      const merged = mergeCaptures(captures);
      const canvas = frameImage(merged, settings, post);
      await copyPngToClipboard(await canvasToPngBlob(canvas));
      const count = entries.length;
      clearSelection();
      const suffix = hasCollapsed ? ' · 含未展开长回复' : (scale < settings.scale ? ' · 长图已自动调整清晰度' : '');
      toast(`已复制 ${count} 条帖子的合并截图${suffix || '，可直接粘贴'}`);
    } catch (error) {
      console.warn('[Xshots]', error, error.assetUrl ? { kind: error.assetKind, url: error.assetUrl, code: error.code } : '');
      const text = /Extension context invalidated|Receiving end does not exist/i.test(error?.message)
        ? '插件已更新，请刷新 X 页面后再试。'
        : (error?.message || '合并截图失败，请刷新页面后重试。');
      toast(text, true, 8000);
    } finally {
      busy = false;
      syncSelectionUI();
    }
  }

  // ---------- X video discovery & resolution ----------
  const videoStore = new Map(); // tweetId -> videos[]
  const MAX_VIDEO_STORE = 200;
  let videoProbeSeq = 0;

  function cacheTweetVideos(tweetId, videos) {
    if (!tweetId || !Array.isArray(videos) || !videos.length) return;
    if (videoStore.has(tweetId)) videoStore.delete(tweetId);
    videoStore.set(tweetId, videos);
    if (videoStore.size > MAX_VIDEO_STORE) {
      videoStore.delete(videoStore.keys().next().value);
    }
  }

  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin) return;
    const data = event.data;
    if (data?.type === 'XS_VIDEO_CAPTURED' && data.tweetId && Array.isArray(data.videos)) {
      cacheTweetVideos(String(data.tweetId), data.videos);
    }
  });

  function probeMainWorldVideos(tweetId) {
    if (!tweetId) return Promise.resolve([]);
    return new Promise(resolve => {
      const reqId = `vp_${++videoProbeSeq}_${Date.now()}`;
      const timer = setTimeout(() => {
        window.removeEventListener('message', onMsg);
        resolve([]);
      }, 450);
      function onMsg(event) {
        if (event.source !== window || event.origin !== location.origin) return;
        const d = event.data;
        if (d?.type !== 'XS_VIDEO_PROBE_RES' || d.reqId !== reqId) return;
        clearTimeout(timer);
        window.removeEventListener('message', onMsg);
        const videos = Array.isArray(d.videos) ? d.videos : [];
        if (videos.length) cacheTweetVideos(tweetId, videos);
        resolve(videos);
      }
      window.addEventListener('message', onMsg);
      window.postMessage({ type: 'XS_VIDEO_PROBE_REQ', reqId, tweetId }, location.origin);
    });
  }

  function extractDomDirectVideos(article) {
    if (!article) return [];
    const results = [];
    const seen = new Set();
    for (const video of article.querySelectorAll('video')) {
      const src = video.currentSrc || video.getAttribute('src') ||
        video.querySelector('source[src]')?.getAttribute('src') || '';
      if (!/^https:\/\/video\.twimg\.com\/.+\.mp4(?:[?#]|$)/i.test(src)) continue;
      if (seen.has(src)) continue;
      seen.add(src);
      const isGif = /\/tweet_video\//i.test(src);
      results.push({
        id: String(results.length + 1),
        isGif,
        durationMs: Number.isFinite(video.duration) ? Math.round(video.duration * 1000) : 0,
        poster: video.poster || '',
        variants: [{
          url: src,
          bitrate: 0,
          width: video.videoWidth || 0,
          height: video.videoHeight || 0,
          label: isGif ? 'GIF (MP4)' : (video.videoWidth && video.videoHeight ? `${video.videoWidth}×${video.videoHeight}` : '原画 MP4')
        }]
      });
    }
    return results;
  }

  function articleHasVideo(article) {
    if (!article) return false;
    if (article.querySelector('video, [data-testid="videoPlayer"], [data-testid="videoComponent"], [aria-label="Video"], img[src*="video_thumb"], img[src*="amplify_video_thumb"], img[src*="ext_tw_video_thumb"], img[src*="tweet_video_thumb"]')) return true;
    const post = getPost(article);
    return Boolean(post && videoStore.has(post.id));
  }

  function visiblePost() {
    return queryTweets().map(article => {
      const rect = article.getBoundingClientRect();
      const visible = Math.max(0, Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0));
      return { article, score: visible && rect.right > 0 && rect.left < innerWidth ? visible / Math.min(rect.height, innerHeight) - Math.abs(rect.top) / 100000 : 0 };
    }).filter(item => item.score > 0).sort((a, b) => b.score - a.score)[0]?.article;
  }

  function findVideoTarget() {
    const statusPost = parsePostUrl(location.href);
    const tweets = queryTweets();

    // 1. On a tweet detail page, prefer the primary status tweet if it has a video.
    if (statusPost) {
      const mainArticle = tweets.find(a => getPost(a)?.id === statusPost.id);
      if (mainArticle && articleHasVideo(mainArticle)) {
        return { article: mainArticle, post: statusPost, hasVideo: true };
      }
    }

    // 2. Otherwise pick the most visible tweet on screen that contains a video.
    const visibleVideo = tweets
      .filter(articleHasVideo)
      .map(article => {
        const rect = article.getBoundingClientRect();
        const visible = Math.max(0, Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0));
        return { article, score: visible && rect.right > 0 && rect.left < innerWidth ? visible / Math.min(rect.height, innerHeight) - Math.abs(rect.top) / 100000 : 0 };
      })
      .filter(item => item.score > 0)
      .sort((a, b) => b.score - a.score)[0]?.article;

    if (visibleVideo) {
      return { article: visibleVideo, post: getPost(visibleVideo) || statusPost, hasVideo: true };
    }

    // 3. Fallback to primary status tweet or visible tweet (no video detected in DOM yet).
    const fallbackArticle = (statusPost && tweets.find(a => getPost(a)?.id === statusPost.id)) || visiblePost();
    const fallbackPost = (fallbackArticle && getPost(fallbackArticle)) || statusPost;
    return { article: fallbackArticle, post: fallbackPost, hasVideo: false };
  }

  async function resolveVideosForTarget() {
    const target = findVideoTarget();
    const post = target.post;
    if (!post?.id) {
      return { ok: false, error: '当前画面没有可识别的 X 帖子，请滚动到包含视频的帖子位置。' };
    }

    let videos = videoStore.get(post.id) || [];
    if (!videos.length) {
      videos = await probeMainWorldVideos(post.id);
    }
    if (!videos.length && target.article) {
      videos = extractDomDirectVideos(target.article);
    }
    // Check quoted tweet inside article if primary tweet itself has no video.
    if (!videos.length && target.article) {
      for (const a of target.article.querySelectorAll('a[href*="/status/"]')) {
        const q = parsePostUrl(a.href);
        if (q && q.id !== post.id) {
          videos = videoStore.get(q.id) || await probeMainWorldVideos(q.id);
          if (videos.length) break;
        }
      }
    }
    // Official Twitter Syndication CDN fallback (handles already-open tabs / public videos).
    if (!videos.length) {
      try {
        const res = await message({ type: 'XS_RESOLVE_X_VIDEO', tweetId: post.id });
        if (Array.isArray(res?.videos) && res.videos.length) {
          videos = res.videos;
          cacheTweetVideos(post.id, videos);
        }
      } catch (err) {
        if (target.hasVideo) {
          return { ok: false, error: err?.message || '未能解析该视频，请刷新 X 页面后重试。' };
        }
      }
    }

    return { ok: true, post, videos };
  }

  chrome.runtime.onMessage.addListener((payload, _sender, respond) => {
    if (payload?.type === 'XS_STATUS') {
      const vt = findVideoTarget();
      respond({
        ok: true,
        count: queryTweets().length,
        selectedCount: selectedPosts.size,
        busy,
        hasVideo: Boolean(vt.hasVideo),
        videoPost: vt.post ? { id: vt.post.id, username: vt.post.username } : null
      });
    } else if (payload?.type === 'XS_GET_VIDEOS') {
      resolveVideosForTarget().then(
        respond,
        error => respond({ ok: false, error: error?.message || '获取视频信息失败，请刷新页面后重试。' })
      );
      return true;
    } else if (payload?.type === 'XS_EXPORT_VISIBLE') {
      if (busy) { respond({ ok: false, error: '正在生成截图，请稍候。' }); return; }
      if (selectedPosts.size > 1) {
        respond({ ok: true });
        void exportSelectedPosts();
        return;
      }
      const article = visiblePost();
      if (!article) { respond({ ok: false, error: '当前画面没有帖子，请滚动到帖子位置。' }); return; }
      respond({ ok: true });
      void exportPost(article, article.querySelector('[data-xs-export]'));
    }
  });
  let scheduled = false;
  let pendingRelayout = false;
  function scheduleAddButtons(delay = 200, forceRelayout = false) {
    if (forceRelayout) pendingRelayout = true;
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      const relayout = pendingRelayout;
      pendingRelayout = false;
      addButtons(relayout);
    }, delay);
  }
  function isOwnUiNode(node) {
    return node?.nodeType === 1 && (node.hasAttribute('data-xs-toast-host') || node.hasAttribute('data-xs-dock-host'));
  }
  const observer = new MutationObserver(records => {
    if (!records.some(record =>
      [...record.addedNodes, ...record.removedNodes].some(node => !isOwnUiNode(node))
    )) return;
    scheduleAddButtons(200);
  });
  observer.observe(document.body, { childList: true, subtree: true });
  window.addEventListener('resize', () => scheduleAddButtons(200, true));
  window.addEventListener('scroll', () => scheduleAddButtons(250), { passive: true });
  addButtons();
})();
