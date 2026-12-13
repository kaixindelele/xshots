(() => {
  'use strict';
  if (globalThis.__zhshotsLoaded) return;
  globalThis.__zhshotsLoaded = true;

  const { normalizeSettings, parseZhihuUrl: parseContentUrl, captureScale } = globalThis.Xshots;

  const ITEM = '.AnswerItem, .ArticleItem, .PinItem, article.Post-Main';
  const TITLE_SEL = '.ContentItem-title, .Post-Title';
  const IGNORE_INSIDE = [
    '[data-zs-ui]', '[data-zs-toolbar]',
    '.ContentItem-actions', '.ContentItem-more', '.ContentItem-rightButton',
    '.RichContent-collapsedText', '.Reward', '.Post-SideActions', '.Post-Sub',
    '.FollowButton', '.Popover-content', '.AnswerItem-selfMenu', '.ColumnPageHeader',
    '.Comments-container', '.Voters .Button--plain', 'noscript'
  ].join(',');

  const FRAME_PADDING = 44;
  const FONT = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
  const CAMERA_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 5 10 3h4l1.5 2H20a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><circle cx="12" cy="12.5" r="4" stroke="currentColor" stroke-width="1.7"/></svg>';
  const PLUS_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

  let busy = false;
  let toastHost;
  let toastTimer;
  let dockHost;
  let selectionSeq = 0;
  let fallbackSeq = 0;

  const selected = new Map(); // key -> entry
  const hostKeys = new WeakMap();
  const hostToolbars = new WeakMap();
  const assetCache = new Map();
  const inFlightAssets = new Map();
  const MAX_ASSET_CACHE = 120;

  // ---------- messaging / toast ----------
  async function message(payload) {
    try {
      const result = await chrome.runtime.sendMessage(payload);
      if (!result?.ok) {
        throw Object.assign(new Error(result?.error || '插件未能完成操作，请重试。'), { code: result?.code });
      }
      return result;
    } catch (error) {
      if (/Extension context invalidated|Receiving end does not exist/i.test(error?.message || '')) {
        throw new Error('插件已更新，请刷新知乎页面后再试。');
      }
      throw error;
    }
  }

  function toast(text, error = false, duration = 5000) {
    if (!toastHost?.isConnected) {
      toastHost = document.createElement('div');
      toastHost.dataset.zsUi = '';
      toastHost.dataset.zsToastHost = '';
      const root = toastHost.attachShadow({ mode: 'closed' });
      const style = document.createElement('style');
      style.textContent = `:host{all:initial;position:fixed;bottom:28px;left:50%;transform:translateX(-50%);z-index:2147483647;max-width:calc(100vw - 32px);pointer-events:none}div{box-sizing:border-box;padding:13px 20px;border-radius:12px;background:#162238;color:#fff;font:500 13.5px/1.55 ${FONT};box-shadow:0 10px 32px rgba(10,20,40,.32);border:1px solid rgba(255,255,255,.12);max-width:520px}div[data-error]{background:#692228;border-color:rgba(255,180,180,.22)}`;
      const box = document.createElement('div');
      box.setAttribute('role', 'status');
      box.setAttribute('aria-live', 'polite');
      root.append(style, box);
      toastHost._text = box;
      document.documentElement.append(toastHost);
    }
    toastHost._text.textContent = text;
    toastHost._text.toggleAttribute('data-error', error);
    toastHost.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastHost.style.display = 'none'; }, duration);
  }

  // ---------- text & DOM helpers ----------
  function textOf(node) {
    return (node?.textContent || '').replace(/[\u200b-\u200d\ufeff\s]+/g, ' ').trim();
  }

  function isHiddenElement(el) {
    if (!el || !el.isConnected) return true;
    if (el.closest('[aria-hidden="true"], [hidden]')) return true;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return true;
    return false;
  }

  function parseZop(el) {
    const raw = el?.getAttribute?.('data-zop');
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return null; }
  }

  function formatCount(num) {
    const n = Number(num);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n >= 10000) return `${(n / 10000).toFixed(1).replace(/\.0$/, '')} 万`;
    return n.toLocaleString('zh-CN');
  }

  // Locate author block in sibling .FeedSource when Feed cards place AuthorInfo outside .AnswerItem/.PinItem.
  function findExternalAuthor(el) {
    if (!el || el.dataset.zsHost === 'comment') return null;
    const ownAuthor = [...el.querySelectorAll('.AuthorInfo, .Post-Author')]
      .find(n => !n.closest('.Comments-container') && textOf(n).length > 0);
    if (ownAuthor) return null;
    const feed = el.closest('.Feed, .TopstoryItem');
    if (!feed) return null;
    const byline = feed.querySelector('.FeedSource > .AuthorInfo, .FeedSource .AuthorInfo.FeedSource-byline, .FeedSource .AuthorInfo');
    if (byline && !el.contains(byline) && textOf(byline).length > 0) return byline;
    // Direct-authored feed items (e.g. "锦恢 发布了想法 · 15 分钟前") have no .AuthorInfo.FeedSource-byline;
    // the author name & badges live directly inside .FeedSource-firstline.
    const firstline = feed.querySelector('.FeedSource > .FeedSource-firstline, .FeedSource-firstline');
    if (firstline && !el.contains(firstline) && firstline.querySelector('.UserLink')) return firstline;
    return null;
  }

  // Discover all visible top-level items (answers/articles/pins) and individual comment bodies.
  function findHosts() {
    const results = [];
    const seen = new Set();

    document.querySelectorAll(ITEM).forEach(el => {
      if (el.parentElement?.closest(ITEM)) return;
      if (isHiddenElement(el)) return;
      const rect = el.getBoundingClientRect();
      if (rect.width < 180 || rect.height < 36) return;
      el.dataset.zsHost = 'item';
      seen.add(el);
      results.push({ el, isComment: false });
    });

    // Anchor on .CommentContent -> walk up to the direct child of [data-id] so parent comments
    // never swallow their nested child replies, and modal/drawer comments are supported too.
    document.querySelectorAll('.CommentContent').forEach(content => {
      if (isHiddenElement(content)) return;
      const idWrap = content.closest('[data-id]');
      if (!idWrap) return;
      let body = content;
      while (body && body.parentElement && body.parentElement !== idWrap) {
        body = body.parentElement;
      }
      if (!body || body === content) {
        body = idWrap.querySelector('[data-id]') ? content.parentElement : idWrap;
      }
      if (!body || seen.has(body) || isHiddenElement(body)) return;
      const rect = body.getBoundingClientRect();
      if (rect.width < 130 || rect.height < 24) return;
      body.dataset.zsHost = 'comment';
      body.dataset.zsCommentId = idWrap.dataset.id || '';
      body.dataset.zsReply = idWrap.parentElement?.closest('[data-id]') ? 'true' : 'false';
      seen.add(body);
      results.push({ el: body, isComment: true });
    });

    return results;
  }

  function itemInfo(el) {
    if (el.dataset.zsHost === 'comment') {
      const parent = el.parentElement?.closest(ITEM);
      const p = parent ? itemInfo(parent) : { url: parseContentUrl(location.href)?.url || location.href.split(/[?#]/)[0], title: '' };
      return {
        kind: 'comment',
        url: p.url,
        title: '',
        isReply: el.dataset.zsReply === 'true'
      };
    }

    const zop = parseZop(el);
    const isArticle = el.matches('.ArticleItem, article.Post-Main') || zop?.type === 'article';
    const isPin = el.matches('.PinItem') || zop?.type === 'pin';
    let parsed = null;

    // 1. Direct child meta[itemprop="url"] (avoids picking question URL inside .ContentItem-title).
    const directMeta = [...el.children].find(c => c.tagName === 'META' && c.getAttribute('itemprop') === 'url');
    if (directMeta) parsed = parseContentUrl(directMeta.getAttribute('content'));

    // 2. Header / timestamp / title links (never scan body .RichText links).
    if (!parsed) {
      for (const a of el.querySelectorAll('.ContentItem-title a[href], .ContentItem-time a[href], .Post-Header a[href], .Post-Title a[href]')) {
        if (a.closest('.Comments-container')) continue;
        parsed = parseContentUrl(a.getAttribute('href') || a.href);
        if (parsed) break;
      }
    }

    // 3. Reconstruct canonical URL from data-zop.
    if (!parsed && zop?.itemId && /^\d+$/.test(String(zop.itemId))) {
      const id = String(zop.itemId);
      if (zop.type === 'pin') parsed = { kind: 'pin', id, url: `https://www.zhihu.com/pin/${id}` };
      else if (zop.type === 'article') parsed = { kind: 'article', id, url: `https://zhuanlan.zhihu.com/p/${id}` };
      else if (zop.type === 'answer') {
        const qMeta = el.querySelector('.ContentItem-title meta[itemprop="url"]')?.getAttribute('content') || location.href;
        const qMatch = /\/question\/(\d+)/.exec(qMeta || '');
        parsed = {
          kind: 'answer',
          id,
          url: qMatch ? `https://www.zhihu.com/question/${qMatch[1]}/answer/${id}` : `https://www.zhihu.com/answer/${id}`
        };
      }
    }

    // 4. Current page URL.
    if (!parsed) parsed = parseContentUrl(location.href);

    let title = '';
    if (!isPin && !el.querySelector(TITLE_SEL)) {
      title = textOf(document.querySelector('.QuestionHeader-title')) ||
        (typeof zop?.title === 'string' ? zop.title.trim() : '') ||
        el.querySelector(':scope > meta[itemprop="name"]')?.getAttribute('content') || '';
    }

    return {
      kind: isArticle ? 'article' : isPin ? 'pin' : 'answer',
      id: parsed?.id || (zop?.itemId ? String(zop.itemId) : ''),
      url: parsed?.url || location.href.split(/[?#]/)[0],
      title
    };
  }

  function metricsOf(el) {
    if (el.dataset.zsHost === 'comment') return '';
    const parts = [];

    // Upvote count: prefer structured meta, fall back to VoteButton text.
    const upMeta = [...el.children].find(c => c.tagName === 'META' && c.getAttribute('itemprop') === 'upvoteCount');
    const upNum = upMeta ? Number(upMeta.getAttribute('content')) : NaN;
    if (Number.isFinite(upNum) && upNum > 0) {
      parts.push(`赞同 ${formatCount(upNum)}`);
    } else {
      const voteBtn = [...el.querySelectorAll('.VoteButton:not(.VoteButton--down)')]
        .find(b => !b.closest('.Comments-container'));
      const voteText = textOf(voteBtn);
      const m = voteText.match(/(\d[\d.,]*\s*万?)/);
      if (m) parts.push(`赞同 ${m[1].trim()}`);
    }

    // Comment count: prefer structured meta (stays accurate even when button says "收起评论").
    const cmMeta = [...el.children].find(c => c.tagName === 'META' && c.getAttribute('itemprop') === 'commentCount');
    const cmNum = cmMeta ? Number(cmMeta.getAttribute('content')) : NaN;
    if (Number.isFinite(cmNum) && cmNum > 0) {
      parts.push(`${formatCount(cmNum)} 条评论`);
    } else {
      const cmBtn = [...el.querySelectorAll('.ContentItem-actions button')]
        .filter(b => !b.closest('.Comments-container'))
        .map(textOf)
        .find(t => /\d[\d.,]*\s*万?\s*条?评论/.test(t));
      if (cmBtn) {
        parts.push(cmBtn);
      } else {
        const headerCount = [...el.querySelectorAll('.Comments-container div, .Comments-container span')]
          .map(textOf)
          .find(t => /^\d[\d.,]*\s*万?\s*条评论$/.test(t));
        if (headerCount) parts.push(headerCount);
      }
    }

    return parts.join('  ·  ');
  }

  function itemKey(el) {
    if (hostKeys.has(el)) return hostKeys.get(el);
    let key;
    if (el.dataset.zsHost === 'comment') {
      key = `comment:${el.dataset.zsCommentId || (++fallbackSeq)}`;
    } else {
      const zop = parseZop(el);
      if (zop?.itemId) {
        key = `${zop.type || 'item'}:${zop.itemId}`;
      } else {
        const info = itemInfo(el);
        key = info.id ? `${info.kind}:${info.id}` : `dom:${++fallbackSeq}`;
      }
    }
    hostKeys.set(el, key);
    return key;
  }

  function isCollapsedItem(el) {
    if (!el || el.dataset.zsHost === 'comment') return false;
    const moreBtn = [...el.querySelectorAll('.ContentItem-more')]
      .find(b => !b.closest('.Comments-container') && /阅读全文|展开/.test(textOf(b)));
    if (moreBtn && !isHiddenElement(moreBtn)) return true;
    const collapsed = [...el.querySelectorAll('.RichContent.is-collapsed, .RichContent--unexpand')]
      .find(n => !n.closest('.Comments-container'));
    if (collapsed && collapsed.querySelector('.ContentItem-more')) return true;
    return false;
  }

  // ---------- selection & dock UI ----------
  function orderedSelected() {
    for (const entry of selected.values()) {
      if (entry.el && !entry.el.isConnected) entry.el = null;
      if (entry.el) entry.domY = entry.el.getBoundingClientRect().top + scrollY;
    }
    return [...selected.values()].sort((a, b) =>
      Math.abs(a.domY - b.domY) > 4 ? a.domY - b.domY : a.addedOrder - b.addedOrder
    );
  }

  function ensureDock() {
    if (dockHost?.isConnected) return dockHost;
    dockHost = document.createElement('div');
    dockHost.dataset.zsUi = '';
    dockHost.dataset.zsDockHost = '';
    const root = dockHost.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = `:host{all:initial;position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:2147483646;display:none}div.bar{display:flex;align-items:center;gap:10px;padding:8px 10px 8px 16px;border-radius:999px;background:rgba(20,30,48,.94);backdrop-filter:blur(12px);border:1px solid rgba(255,255,255,.14);box-shadow:0 12px 36px rgba(10,18,34,.34);color:#f7f8fa;font:500 13px/1 ${FONT};white-space:nowrap}button{appearance:none;border:0;border-radius:999px;cursor:pointer;font:600 12px/1 ${FONT};padding:8px 14px;transition:background-color .15s,transform .12s}button.clear{background:rgba(255,255,255,.12);color:#d7dde8}button.clear:hover{background:rgba(255,255,255,.2)}button.merge{background:#056de8;color:#fff}button.merge:hover:not(:disabled){background:#1a7ef5}button:active:not(:disabled){transform:scale(.97)}button:disabled{opacity:.6;cursor:wait}`;
    const bar = document.createElement('div');
    bar.className = 'bar';
    const count = document.createElement('span');
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'clear';
    clear.textContent = '清空';
    clear.addEventListener('click', clearSelection);
    const merge = document.createElement('button');
    merge.type = 'button';
    merge.className = 'merge';
    merge.textContent = '合并截图';
    merge.addEventListener('click', () => { void exportSelected(); });
    bar.append(count, clear, merge);
    root.append(style, bar);
    dockHost._count = count;
    dockHost._merge = merge;
    document.documentElement.append(dockHost);
    return dockHost;
  }

  function syncSelectionUI() {
    const ordered = orderedSelected();
    const indexMap = new Map(ordered.map((e, i) => [e.key, i + 1]));
    document.querySelectorAll('[data-zs-toolbar]').forEach(toolbar => {
      const host = toolbar._zsHost;
      const btn = toolbar.querySelector('[data-zs-select]');
      if (!btn) return;
      const order = host ? indexMap.get(itemKey(host)) : null;
      const badge = btn.querySelector('[data-zs-badge]');
      if (order) {
        btn.dataset.zsSelected = 'true';
        if (badge) badge.textContent = String(order);
        btn.title = `已选第 ${order} 条（点击取消）`;
        btn.setAttribute('aria-pressed', 'true');
      } else {
        delete btn.dataset.zsSelected;
        if (badge) badge.textContent = '';
        btn.title = '加入多选合并截图';
        btn.setAttribute('aria-pressed', 'false');
      }
    });
    if (!selected.size) {
      if (dockHost) dockHost.style.display = 'none';
      return;
    }
    const dock = ensureDock();
    dock._count.textContent = `已选 ${ordered.length} 条`;
    dock._merge.textContent = ordered.length > 1 ? `合并截图 (${ordered.length})` : '截图并复制';
    dock._merge.disabled = busy;
    dock.style.display = 'block';
  }

  function clearSelection() {
    selected.clear();
    syncSelectionUI();
  }

  // Keep a lightweight detached DOM snapshot so multi-select still works if Zhihu unmounts
  // a comment modal or recycles virtualized feed items before the user clicks merge.
  function captureLightweightSnapshot(el, entry) {
    try {
      const rect = el.getBoundingClientRect();
      entry.width = Math.ceil(rect.width);
      entry.height = Math.ceil(rect.height);
      entry.background = effectiveBackground(el);
      entry.info = itemInfo(el);
      entry.metrics = metricsOf(el);
      entry.isComment = el.dataset.zsHost === 'comment';
      entry.isReply = el.dataset.zsReply === 'true';

      const snap = el.cloneNode(true);
      snap.querySelectorAll('[data-zs-ui], [data-zs-toolbar]').forEach(n => n.remove());
      if (!entry.isComment) {
        snap.querySelectorAll('.Comments-container').forEach(n => n.remove());
      }
      entry.snapshot = snap;

      const extAuthor = findExternalAuthor(el);
      if (extAuthor) {
        const authorSnap = extAuthor.cloneNode(true);
        authorSnap.querySelectorAll('[data-zs-ui], [data-zs-toolbar], .FollowButton').forEach(n => n.remove());
        entry.extAuthorSnapshot = authorSnap;
      } else {
        entry.extAuthorSnapshot = null;
      }
    } catch {
      // Non-fatal: live element capture remains primary.
    }
  }

  function toggleSelect(el) {
    const key = itemKey(el);
    if (selected.has(key)) {
      selected.delete(key);
    } else {
      const rect = el.getBoundingClientRect();
      const entry = {
        key,
        el,
        addedOrder: ++selectionSeq,
        domY: rect.top + scrollY,
        width: Math.ceil(rect.width),
        height: Math.ceil(rect.height),
        background: effectiveBackground(el),
        info: itemInfo(el),
        metrics: metricsOf(el),
        isComment: el.dataset.zsHost === 'comment',
        isReply: el.dataset.zsReply === 'true',
        snapshot: null,
        extAuthorSnapshot: null
      };
      captureLightweightSnapshot(el, entry);
      selected.set(key, entry);
      prefetchHostAssets(el);
    }
    syncSelectionUI();
  }

  // ---------- button creation & smart header mounting ----------
  function stopEvent(event) {
    event.stopPropagation();
  }

  function createToolbar(el, isComment) {
    const toolbar = document.createElement('div');
    toolbar.dataset.zsUi = '';
    toolbar.dataset.zsToolbar = isComment ? 'comment' : 'item';
    toolbar._zsHost = el;

    const selectBtn = document.createElement('button');
    selectBtn.type = 'button';
    selectBtn.dataset.zsSelect = '';
    selectBtn.title = '加入多选合并截图';
    selectBtn.setAttribute('aria-label', '加入多选合并截图');
    selectBtn.setAttribute('aria-pressed', 'false');
    selectBtn.innerHTML = `${PLUS_SVG}<span data-zs-badge></span>`;

    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.dataset.zsExport = '';
    exportBtn.title = '截图并复制到剪贴板';
    exportBtn.setAttribute('aria-label', '截图并复制到剪贴板');
    exportBtn.innerHTML = CAMERA_SVG;

    for (const btn of [selectBtn, exportBtn]) {
      ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'dblclick'].forEach(t => btn.addEventListener(t, stopEvent));
      btn.addEventListener('pointerenter', () => prefetchHostAssets(el), { passive: true });
    }
    selectBtn.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      toggleSelect(el);
    });
    exportBtn.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      void exportOne(el, exportBtn);
    });

    toolbar.append(selectBtn, exportBtn);
    return toolbar;
  }

  function clearToolbarPlacement(toolbar) {
    delete toolbar.dataset.zsBeforeFollow;
    delete toolbar.dataset.zsFloating;
  }

  function mountCommentToolbar(el, toolbar) {
    toolbar.dataset.zsToolbar = 'comment';
    clearToolbarPlacement(toolbar);

    // Best anchor: right before the top-right "..." dots icon in the comment header flex row.
    const dotsSvg = el.querySelector('svg.ZDI--Dots24');
    const dotsAnchor = dotsSvg ? (dotsSvg.closest('button') || dotsSvg) : null;
    if (dotsAnchor && dotsAnchor.parentElement && el.contains(dotsAnchor.parentElement)) {
      const row = dotsAnchor.parentElement;
      if (toolbar.parentElement !== row || toolbar.nextElementSibling !== dotsAnchor) {
        if (!/flex/.test(getComputedStyle(row).display)) row.dataset.zsRow = '';
        row.insertBefore(toolbar, dotsAnchor);
      }
      return true;
    }

    // Fallback 1: header row directly preceding .CommentContent.
    const content = el.querySelector('.CommentContent');
    const headerRow = content?.previousElementSibling;
    if (headerRow && headerRow.nodeType === 1) {
      if (toolbar.parentElement !== headerRow) {
        if (!/flex/.test(getComputedStyle(headerRow).display)) headerRow.dataset.zsRow = '';
        headerRow.append(toolbar);
      }
      return true;
    }

    // Fallback 2: floating top-right of comment body.
    if (getComputedStyle(el).position === 'static') el.dataset.zsPositioned = '';
    toolbar.dataset.zsFloating = '';
    if (toolbar.parentElement !== el) el.append(toolbar);
    return true;
  }

  function mountItemToolbar(el, toolbar) {
    toolbar.dataset.zsToolbar = 'item';
    clearToolbarPlacement(toolbar);

    // Strategy 1: Right before native .FollowButton in the author/header flex row (Question/Answer/Zhuanlan pages).
    const followBtn = [...el.querySelectorAll('.FollowButton')]
      .find(b => !b.closest('.Comments-container') && !isHiddenElement(b));
    if (followBtn && followBtn.parentElement && el.contains(followBtn.parentElement)) {
      const row = followBtn.parentElement;
      toolbar.dataset.zsBeforeFollow = '';
      followBtn.dataset.zsAfterToolbar = '';
      if (!/flex/.test(getComputedStyle(row).display)) row.dataset.zsRow = '';
      if (toolbar.parentElement !== row || toolbar.nextElementSibling !== followBtn) {
        row.insertBefore(toolbar, followBtn);
      }
      return true;
    }

    // Strategy 2: Inside .AuthorInfo (either inside el, or in sibling .FeedSource on Feed pages).
    const ownAuthor = [...el.querySelectorAll('.AuthorInfo, .Post-Author')]
      .find(n => !n.closest('.Comments-container') && textOf(n).length > 0);
    const authorRoot = ownAuthor || findExternalAuthor(el);
    if (authorRoot) {
      if (authorRoot.classList.contains('FeedSource-firstline')) {
        authorRoot.dataset.zsFirstlineRow = '';
      } else {
        authorRoot.dataset.zsRow = '';
      }
      if (toolbar.parentElement !== authorRoot) authorRoot.append(toolbar);
      return true;
    }

    // Strategy 3: Inline right of .ContentItem-title / .Post-Title (e.g. Recommend feed cards without author row).
    const titleEl = [...el.querySelectorAll(TITLE_SEL)]
      .find(n => !n.closest('.Comments-container'));
    if (titleEl) {
      titleEl.dataset.zsTitleRow = '';
      if (toolbar.parentElement !== titleEl) titleEl.append(toolbar);
      return true;
    }

    // Strategy 4: Floating top-right fallback.
    if (getComputedStyle(el).position === 'static') el.dataset.zsPositioned = '';
    toolbar.dataset.zsFloating = '';
    if (toolbar.parentElement !== el) el.append(toolbar);
    return true;
  }

  function addButtons() {
    const hosts = findHosts();
    const activeHosts = new Set();

    for (const { el, isComment } of hosts) {
      activeHosts.add(el);
      let toolbar = hostToolbars.get(el);
      if (toolbar && !toolbar.isConnected) {
        toolbar = null;
      }
      if (!toolbar) {
        toolbar = createToolbar(el, isComment);
        hostToolbars.set(el, toolbar);
      }
      if (isComment) mountCommentToolbar(el, toolbar);
      else mountItemToolbar(el, toolbar);
    }

    // Clean up orphaned toolbars whose host element was removed by React.
    document.querySelectorAll('[data-zs-toolbar]').forEach(toolbar => {
      if (!toolbar._zsHost || !toolbar._zsHost.isConnected) {
        toolbar.remove();
      }
    });

    if (selected.size) syncSelectionUI();
  }

  // ---------- color & asset pipeline ----------
  function parseRgb(value) {
    const m = /rgba?\(([^)]+)\)/.exec(value || '');
    if (!m) return null;
    const p = m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 && !Number.isNaN(p[3]) ? p[3] : 1 };
  }

  function effectiveBackground(el) {
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      const c = parseRgb(getComputedStyle(node).backgroundColor);
      if (c && c.a > 0.6) return `rgb(${c.r}, ${c.g}, ${c.b})`;
    }
    const body = parseRgb(getComputedStyle(document.body).backgroundColor);
    if (body && body.a > 0.6) return `rgb(${body.r}, ${body.g}, ${body.b})`;
    return document.documentElement.dataset.theme === 'dark' ? '#121212' : '#ffffff';
  }

  function isDark(color) {
    const c = parseRgb(color);
    return c ? (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) < 128 : false;
  }

  function normalizeUrl(u) {
    if (!u || typeof u !== 'string') return '';
    u = u.trim();
    if (!u || u.startsWith('blob:')) return '';
    if (u.startsWith('//')) u = 'https:' + u;
    else if (u.startsWith('http://')) u = 'https://' + u.slice(7);
    return u;
  }

  function isEmptySvgPlaceholder(url) {
    if (!/^data:image\/svg\+xml/i.test(url)) return false;
    try {
      const decoded = url.includes(';base64,')
        ? atob(url.split(';base64,')[1] || '')
        : decodeURIComponent(url.split(',').slice(1).join(','));
      return !/<(?:path|circle|rect|polygon|polyline|line|ellipse|text|use|image)\b/i.test(decoded);
    } catch {
      return true;
    }
  }

  function extractCssUrls(value) {
    if (!value || value === 'none' || !value.includes('url(')) return [];
    const urls = [];
    const re = /url\(\s*(['"]?)(.*?)\1\s*\)/g;
    let m;
    while ((m = re.exec(value)) !== null) {
      const u = normalizeUrl(m[2]);
      if (u && !u.startsWith('data:')) urls.push({ raw: m[2], url: u });
    }
    return urls;
  }

  function imageCandidates(img) {
    const isSmall = img.classList.contains('Avatar') ||
      (img.width > 0 && img.width <= 96 && !img.hasAttribute('data-thumbnail-image'));
    const rawList = isSmall
      ? [
          img.currentSrc,
          img.getAttribute('src'),
          img.getAttribute('data-actualsrc'),
          img.getAttribute('data-original')
        ]
      : [
          img.getAttribute('data-original'),
          img.getAttribute('data-actualsrc'),
          img.getAttribute('data-default-watermark-src'),
          img.currentSrc,
          img.getAttribute('src')
        ];
    const out = [];
    for (const raw of rawList) {
      const u = normalizeUrl(raw);
      if (!u || isEmptySvgPlaceholder(u)) continue;
      if (!out.includes(u)) out.push(u);
    }
    return out;
  }

  function cacheAsset(url, dataUrl) {
    if (!url || !dataUrl || url.startsWith('data:')) return;
    if (assetCache.has(url)) assetCache.delete(url);
    assetCache.set(url, dataUrl);
    if (assetCache.size > MAX_ASSET_CACHE) {
      assetCache.delete(assetCache.keys().next().value);
    }
  }

  function fetchRemoteAsset(url) {
    if (!url) return Promise.resolve(null);
    if (url.startsWith('data:')) return Promise.resolve(url);
    if (assetCache.has(url)) return Promise.resolve(assetCache.get(url));
    if (inFlightAssets.has(url)) return inFlightAssets.get(url);
    const promise = message({ type: 'XS_FETCH_IMAGE', url })
      .then(res => {
        cacheAsset(url, res.dataUrl);
        return res.dataUrl;
      })
      .finally(() => {
        inFlightAssets.delete(url);
      });
    inFlightAssets.set(url, promise);
    return promise;
  }

  async function resolveCandidates(candidates) {
    for (const url of candidates) {
      try {
        const dataUrl = await fetchRemoteAsset(url);
        if (dataUrl) return dataUrl;
      } catch {
        // Try next candidate URL.
      }
    }
    return null;
  }

  function isIgnoredDescendant(node, root) {
    if (node === root) return false;
    const ig = node.closest(IGNORE_INSIDE);
    return Boolean(ig && ig !== root && root.contains(ig));
  }

  function prefetchHostAssets(el) {
    if (!el || !el.isConnected) return;
    const roots = [el];
    const ext = findExternalAuthor(el);
    if (ext) roots.push(ext);
    const urls = new Set();
    for (const root of roots) {
      root.querySelectorAll('img').forEach(img => {
        if (isIgnoredDescendant(img, root)) return;
        const first = imageCandidates(img)[0];
        if (first && !first.startsWith('data:') && !assetCache.has(first)) urls.add(first);
      });
    }
    for (const url of urls) {
      fetchRemoteAsset(url).catch(() => {});
    }
  }

  function captureVideoFrame(video) {
    try {
      if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
      const c = document.createElement('canvas');
      c.width = video.videoWidth;
      c.height = video.videoHeight;
      c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', 0.9);
    } catch {
      return null;
    }
  }

  async function collectAssets(roots, cleanup) {
    const entries = [];
    let assetSeq = 0;

    for (const root of roots) {
      if (!root) continue;
      const nodes = [root, ...root.querySelectorAll('*')];
      for (const node of nodes) {
        if (isIgnoredDescendant(node, root)) continue;
        const tag = node.tagName;

        if (tag === 'IMG') {
          const candidates = imageCandidates(node);
          if (!candidates.length) continue;
          const id = String(++assetSeq);
          node.dataset.zsAsset = id;
          cleanup.push(() => { delete node.dataset.zsAsset; });
          const rect = node.getBoundingClientRect();
          const cs = getComputedStyle(node);
          entries.push({
            id,
            kind: 'img',
            candidates,
            width: Math.round(rect.width) || node.width || 0,
            height: Math.round(rect.height) || node.height || 0,
            objectFit: cs.objectFit || 'fill',
            objectPosition: cs.objectPosition || '50% 50%',
            borderRadius: cs.borderRadius || '0px',
            isAvatar: node.classList.contains('Avatar')
          });
          continue;
        }

        if (tag === 'VIDEO') {
          const id = String(++assetSeq);
          const marker = document.createElement('span');
          marker.dataset.zsVideoMarker = id;
          marker.style.display = 'none';
          node.before(marker);
          cleanup.push(() => marker.remove());
          const rect = node.getBoundingClientRect();
          const frame = captureVideoFrame(node);
          const poster = normalizeUrl(node.getAttribute('poster') || node.poster || '');
          entries.push({
            id,
            kind: 'video',
            frame,
            candidates: poster ? [poster] : [],
            width: Math.round(rect.width) || 480,
            height: Math.round(rect.height) || 270
          });
          continue;
        }

        // Inline / computed background-image (e.g. inline @mention avatars in Zhihu pins).
        const bgImg = getComputedStyle(node).backgroundImage;
        const bgUrls = extractCssUrls(bgImg);
        if (bgUrls.length) {
          const id = String(++assetSeq);
          node.dataset.zsAsset = id;
          cleanup.push(() => { delete node.dataset.zsAsset; });
          entries.push({
            id,
            kind: 'bg',
            backgroundImage: bgImg,
            bgUrls
          });
        }
      }
    }

    // Fetch all required images with concurrency cap.
    const dataMap = new Map();
    const jobs = [];
    for (const entry of entries) {
      if (entry.kind === 'img') {
        jobs.push(async () => {
          dataMap.set(entry.id, await resolveCandidates(entry.candidates));
        });
      } else if (entry.kind === 'video') {
        jobs.push(async () => {
          if (entry.frame) {
            dataMap.set(entry.id, entry.frame);
          } else if (entry.candidates.length) {
            dataMap.set(entry.id, await resolveCandidates(entry.candidates));
          }
        });
      } else if (entry.kind === 'bg') {
        jobs.push(async () => {
          const replacements = [];
          for (const item of entry.bgUrls) {
            const dataUrl = await resolveCandidates([item.url]);
            if (dataUrl) replacements.push({ raw: item.raw, dataUrl });
          }
          dataMap.set(entry.id, replacements);
        });
      }
    }

    const queue = [...jobs];
    await Promise.all(Array.from({ length: Math.min(6, queue.length) }, async () => {
      while (queue.length) {
        const job = queue.shift();
        await job();
      }
    }));

    return { entries, dataMap };
  }

  // Pre-fit cover/contain images & rounded avatars onto an offscreen canvas so html2canvas
  // never distorts object-fit or renders jagged border-radius clips.
  async function fittedImage(dataUrl, entry, scale) {
    if (!dataUrl || !entry.width || !entry.height) return dataUrl;
    const needsFit = entry.isAvatar ||
      entry.objectFit === 'cover' ||
      entry.objectFit === 'contain' ||
      entry.objectFit === 'scale-down';
    if (!needsFit) return dataUrl;
    if (/^data:image\/svg\+xml/i.test(dataUrl)) return dataUrl;

    try {
      const img = new Image();
      img.src = dataUrl;
      await img.decode();
      const sw = img.naturalWidth;
      const sh = img.naturalHeight;
      if (!sw || !sh) return dataUrl;

      const dw = Math.max(1, Math.round(entry.width * scale));
      const dh = Math.max(1, Math.round(entry.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = dw;
      canvas.height = dh;
      const ctx = canvas.getContext('2d');
      if (!ctx) return dataUrl;

      if (entry.isAvatar && entry.borderRadius && entry.borderRadius !== '0px') {
        const firstRadius = entry.borderRadius.split(/\s+/)[0];
        const r = firstRadius.endsWith('%')
          ? (parseFloat(firstRadius) / 100) * Math.min(dw, dh)
          : parseFloat(firstRadius) * scale;
        if (Number.isFinite(r) && r > 0) {
          ctx.beginPath();
          ctx.roundRect(0, 0, dw, dh, Math.min(r, dw / 2, dh / 2));
          ctx.clip();
        }
      }

      const fit = entry.isAvatar && entry.objectFit === 'fill' ? 'cover' : entry.objectFit;
      if (fit === 'cover') {
        const ratio = Math.max(dw / sw, dh / sh);
        const rw = sw * ratio;
        const rh = sh * ratio;
        const dx = (dw - rw) / 2;
        const dy = (dh - rh) / 2;
        ctx.drawImage(img, dx, dy, rw, rh);
      } else if (fit === 'contain' || fit === 'scale-down') {
        const ratio = Math.min(dw / sw, dh / sh);
        const rw = sw * ratio;
        const rh = sh * ratio;
        const dx = (dw - rw) / 2;
        const dy = (dh - rh) / 2;
        ctx.drawImage(img, dx, dy, rw, rh);
      } else {
        ctx.drawImage(img, 0, 0, dw, dh);
      }
      return canvas.toDataURL('image/png');
    } catch {
      return dataUrl;
    }
  }

  // ---------- isolated stage rendering ----------
  async function renderItem(el, settings, options = {}) {
    if (!el.isConnected) throw new Error('已选内容已滑出页面，请滑回原位置后重试。');
    const key = itemKey(el);
    let target = el;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await renderOnce(target, settings, options);
      } catch (error) {
        if (!error?.zsDetached) throw error;
        addButtons();
        target = [...document.querySelectorAll('[data-zs-host]')].find(n => itemKey(n) === key);
        if (!target) throw new Error('内容已被页面刷新，请重新点击截图。');
      }
    }
    throw new Error('页面内容正在频繁刷新，请稍后重试。');
  }

  async function renderOnce(el, settings, options = {}) {
    if (!el.isConnected) throw Object.assign(new Error('detached'), { zsDetached: true });
    const isComment = options.isComment ?? (el.dataset.zsHost === 'comment');
    const isReply = options.isReply ?? (el.dataset.zsReply === 'true');
    if (!isComment && isCollapsedItem(el)) {
      throw new Error('请先点「阅读全文」展开内容，再复制完整截图。');
    }

    const rect = el.getBoundingClientRect();
    const naturalWidth = Math.ceil(rect.width);
    const naturalHeight = Math.ceil(rect.height);
    if (naturalWidth < 100 || naturalHeight < 20) {
      throw new Error('内容尚未显示完整，请加载完成后重试。');
    }

    const extAuthor = options.extAuthor !== undefined ? options.extAuthor : findExternalAuthor(el);
    const info = options.info || itemInfo(el);
    const hasSyntheticTitle = Boolean(!isComment && info.title && !options.suppressSyntheticTitle);
    const padX = 24;
    const padTop = isComment ? 18 : (hasSyntheticTitle ? 14 : 26);
    const padBottom = isComment ? 18 : 20;
    const targetWidth = Math.max(options.targetWidth || (naturalWidth + padX * 2), 360);
    const background = options.background || effectiveBackground(el);
    const color = getComputedStyle(el).color || (isDark(background) ? '#e8eaf0' : '#121212');
    const fontFamily = getComputedStyle(el).fontFamily || FONT;
    const padFrame = settings.background === 'plain' ? 0 : FRAME_PADDING;
    const estimatedHeight = naturalHeight + (extAuthor ? 64 : 0) + padTop + padBottom;
    const scale = options.forcedScale || captureScale(
      targetWidth + padFrame * 2,
      estimatedHeight + padFrame * 2 + 100,
      settings.scale
    );

    const cleanup = [];
    try {
      const roots = extAuthor ? [el, extAuthor] : [el];
      const resources = await collectAssets(roots, cleanup);
      if (!el.isConnected) throw Object.assign(new Error('detached'), { zsDetached: true });

      const canvas = await html2canvas(el, {
        scale,
        useCORS: false,
        allowTaint: false,
        backgroundColor: background,
        logging: false,
        imageTimeout: 15000,
        removeContainer: true,
        // Keep ONLY target + ancestors + stylesheets; prunes all other cards/modals/scripts so
        // html2canvas is fast and NEVER throws "Unable to find element in cloned iframe".
        ignoreElements: node => {
          const tag = (node.tagName || '').toUpperCase();
          if (tag === 'SCRIPT' || tag === 'NOSCRIPT' || tag === 'IFRAME' || tag === 'OBJECT' || tag === 'EMBED') return true;
          if (tag === 'LINK') {
            const rel = (node.getAttribute?.('rel') || '').trim().toLowerCase();
            const asAttr = (node.getAttribute?.('as') || '').trim().toLowerCase();
            const href = node.getAttribute?.('href') || '';
            if (rel !== 'stylesheet' || asAttr === 'script' || /\.m?js(?:[?#]|$)/i.test(href)) return true;
          }
          return !node.contains(el) && !el.contains(node) && tag !== 'HEAD' && tag !== 'STYLE' && tag !== 'LINK';
        },
        onclone: async (doc, clone) => {
          // 1. Inject sibling .FeedSource author header into Feed cards when missing inside el.
          if (extAuthor) {
            const authorClone = doc.importNode(extAuthor, true);
            authorClone.querySelectorAll('[data-zs-ui], [data-zs-toolbar], .FollowButton').forEach(n => n.remove());
            authorClone.style.setProperty('margin', '0 0 16px 0', 'important');
            authorClone.style.setProperty('padding', '0', 'important');
            if (authorClone.classList.contains('FeedSource-firstline')) {
              authorClone.style.setProperty('display', 'flex', 'important');
              authorClone.style.setProperty('align-items', 'center', 'important');
              authorClone.style.setProperty('flex-wrap', 'wrap', 'important');
              authorClone.style.setProperty('gap', '4px', 'important');
              authorClone.style.setProperty('font-size', '14px', 'important');
              authorClone.style.setProperty('line-height', '1.4', 'important');
              authorClone.style.setProperty('color', isDark(background) ? '#99a3b8' : '#8590a6', 'important');
              authorClone.querySelectorAll('.UserLink-link').forEach(link => {
                link.style.setProperty('font-weight', '600', 'important');
                link.style.setProperty('font-size', '15px', 'important');
                link.style.setProperty('color', isDark(background) ? '#e8eaf0' : '#121212', 'important');
                link.style.setProperty('text-decoration', 'none', 'important');
              });
              authorClone.querySelectorAll('.UserLink').forEach(ul => {
                ul.style.setProperty('display', 'inline-flex', 'important');
                ul.style.setProperty('align-items', 'center', 'important');
                ul.style.setProperty('gap', '4px', 'important');
              });
            }
            const titleNode = clone.querySelector(TITLE_SEL);
            if (titleNode) titleNode.after(authorClone);
            else clone.prepend(authorClone);
          }

          // Normalize Zhihu's negative title margins & cramped header spacing inside the clone.
          if (!isComment) {
            clone.querySelectorAll(TITLE_SEL).forEach(t => {
              t.style.setProperty('margin', '0 0 14px 0', 'important');
              t.style.setProperty('padding', '0', 'important');
              t.style.setProperty('line-height', '1.45', 'important');
            });
            clone.querySelectorAll('.ContentItem-meta, .Post-Author').forEach(m => {
              if (m.closest('.Comments-container')) return;
              m.style.setProperty('margin-top', '0', 'important');
              m.style.setProperty('margin-bottom', '14px', 'important');
            });
          }

          // 2. Strip UI chrome, injected toolbars, action bars, and nested comments.
          clone.querySelectorAll(IGNORE_INSIDE).forEach(n => { if (n !== clone) n.remove(); });
          clone.querySelectorAll('svg.ZDI--Dots24').forEach(svg => {
            const btn = svg.closest('button');
            (btn && btn !== clone ? btn : svg).remove();
          });

          // Clean comment-specific controls: remove "回复" button and zero-like "喜欢" button,
          // while preserving real like counts (e.g. "♥ 243").
          if (isComment) {
            clone.querySelectorAll('button').forEach(btn => {
              const t = textOf(btn);
              if (t === '回复' || t === '喜欢' || t === '踩' || t === '举报') btn.remove();
            });
          }

          // Remove any layout attributes injected for live page toolbars.
          [clone, ...clone.querySelectorAll('[data-zs-row],[data-zs-firstline-row],[data-zs-title-row],[data-zs-positioned],[data-zs-after-toolbar]')].forEach(n => {
            delete n.dataset.zsRow;
            delete n.dataset.zsFirstlineRow;
            delete n.dataset.zsTitleRow;
            delete n.dataset.zsPositioned;
            delete n.dataset.zsAfterToolbar;
          });

          // 3. Apply prefetched & fitted images, background images, and video frames.
          await Promise.all(resources.entries.map(async entry => {
            if (entry.kind === 'video') {
              const marker = clone.querySelector(`[data-zs-video-marker="${entry.id}"]`);
              const videoEl = marker?.nextElementSibling;
              if (!videoEl) { marker?.remove(); return; }
              const posterData = resources.dataMap.get(entry.id);
              const box = doc.createElement('div');
              const w = Math.min(entry.width || (targetWidth - padX * 2), targetWidth - padX * 2);
              const h = entry.height ? Math.round(entry.height * (w / (entry.width || w))) : Math.round(w * 9 / 16);
              box.style.cssText = `position:relative;display:flex;align-items:center;justify-content:center;width:${w}px;max-width:100%;height:${h}px;border-radius:10px;overflow:hidden;background:#111827;margin:10px 0;`;
              if (posterData) {
                const img = doc.createElement('img');
                img.src = posterData;
                img.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block;';
                const badge = doc.createElement('div');
                badge.style.cssText = 'position:absolute;width:48px;height:48px;border-radius:50%;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;color:#fff;font-size:20px;padding-left:3px;box-sizing:border-box;';
                badge.textContent = '▶';
                box.append(img, badge);
              } else {
                const label = doc.createElement('span');
                label.style.cssText = `color:rgba(255,255,255,.8);font:500 13px/1 ${FONT};`;
                label.textContent = '▶ 视频内容（请在知乎原页观看）';
                box.append(label);
              }
              videoEl.replaceWith(box);
              marker.remove();
              return;
            }

            const node = clone.dataset.zsAsset === entry.id
              ? clone
              : clone.querySelector(`[data-zs-asset="${entry.id}"]`);
            if (!node) return;

            if (entry.kind === 'img') {
              const rawDataUrl = resources.dataMap.get(entry.id);
              node.removeAttribute('srcset');
              node.removeAttribute('loading');
              node.removeAttribute('crossorigin');
              if (rawDataUrl) {
                const fitted = await fittedImage(rawDataUrl, entry, scale);
                const didBake = fitted !== rawDataUrl;
                node.src = fitted;
                node.style.setProperty('opacity', '1', 'important');
                if (entry.isAvatar && entry.width && entry.height) {
                  node.style.setProperty('width', `${entry.width}px`, 'important');
                  node.style.setProperty('height', `${entry.height}px`, 'important');
                  if (didBake) {
                    node.style.setProperty('border-radius', '0', 'important');
                    node.style.setProperty('object-fit', 'fill', 'important');
                  }
                } else if (didBake && entry.width && entry.height && (entry.objectFit === 'cover' || entry.objectFit === 'contain')) {
                  node.style.setProperty('object-fit', 'fill', 'important');
                }
              } else {
                node.style.setProperty('visibility', 'hidden', 'important');
              }
            } else if (entry.kind === 'bg') {
              const replacements = resources.dataMap.get(entry.id) || [];
              if (replacements.length) {
                let value = entry.backgroundImage;
                for (const r of replacements) value = value.split(r.raw).join(r.dataUrl);
                node.style.setProperty('background-image', value, 'important');
              }
            }
          }));

          // 4. Flatten sticky/fixed nodes and release max-height clamps.
          const win = doc.defaultView;
          [clone, ...clone.querySelectorAll('*')].forEach(n => {
            if (!win) return;
            const pos = win.getComputedStyle(n).position;
            if (pos === 'sticky' || pos === 'fixed') {
              n.style.setProperty('position', 'static', 'important');
            }
          });
          clone.querySelectorAll('.RichContent-inner, .RichText, .CommentContent').forEach(n => {
            n.style.setProperty('max-height', 'none', 'important');
            n.style.setProperty('overflow', 'visible', 'important');
          });

          // 5. Mount onto an isolated stage at (0, 0) with uniform width and crisp card padding.
          const stage = doc.createElement('div');
          stage.dataset.zsStage = '';
          stage.style.cssText = `display:block;position:absolute;left:0;top:0;width:${targetWidth}px;margin:0;padding:0;background:${background};`;

          const leftPad = isComment && isReply ? 44 : padX;
          clone.style.setProperty('width', `${targetWidth}px`, 'important');
          clone.style.setProperty('max-width', `${targetWidth}px`, 'important');
          clone.style.setProperty('min-width', `${targetWidth}px`, 'important');
          clone.style.setProperty('height', 'auto', 'important');
          clone.style.setProperty('margin', '0', 'important');
          clone.style.setProperty('padding-top', `${padTop}px`, 'important');
          clone.style.setProperty('padding-right', `${padX}px`, 'important');
          clone.style.setProperty('padding-bottom', `${padBottom}px`, 'important');
          clone.style.setProperty('padding-left', `${leftPad}px`, 'important');
          clone.style.setProperty('position', 'relative', 'important');
          clone.style.setProperty('transform', 'none', 'important');
          clone.style.setProperty('border', '0', 'important');
          clone.style.setProperty('box-shadow', 'none', 'important');
          clone.style.setProperty('overflow', 'hidden', 'important');
          clone.style.setProperty('background-color', background, 'important');
          clone.style.setProperty('color', color, 'important');
          clone.style.setProperty('font-family', fontFamily, 'important');
          clone.style.setProperty('box-sizing', 'border-box', 'important');

          // Subtle vertical thread bar on indented child replies.
          if (isComment && isReply) {
            const bar = doc.createElement('div');
            bar.style.cssText = `position:absolute;left:24px;top:14px;bottom:14px;width:2.5px;border-radius:2px;background:${isDark(background) ? 'rgba(62,155,255,.32)' : 'rgba(5,109,232,.22)'};`;
            clone.append(bar);
          }

          stage.append(clone);
          doc.body.replaceChildren(stage);
          doc.body.style.cssText = `margin:0;padding:0;overflow:visible;background:${background};`;
          const style = doc.createElement('style');
          style.textContent = '[data-zs-stage] *{animation:none!important;transition:none!important;caret-color:transparent!important}[data-zs-ui],[data-zs-toolbar]{display:none!important}[data-zs-stage] img{max-width:100%!important}[data-zs-stage] .ContentItem-title,[data-zs-stage] .Post-Title{margin:0 0 14px 0!important;padding:0!important;line-height:1.45!important}[data-zs-stage] .ContentItem-meta,[data-zs-stage] .Post-Author{margin:0 0 14px 0!important;padding:0!important}';
          doc.head.append(style);

          await Promise.all([...clone.querySelectorAll('img')]
            .filter(img => img.src && doc.defaultView?.getComputedStyle(img).visibility !== 'hidden')
            .map(img => img.decode().catch(() => {})));
        }
      });

      if (!canvas.width || !canvas.height) {
        throw new Error('截图为空，请确认内容已加载完成。');
      }
      const metrics = options.metrics !== undefined ? options.metrics : metricsOf(el);
      return {
        canvas,
        scale,
        background,
        color,
        title: info.title,
        metrics,
        info,
        isComment,
        isReply
      };
    } catch (error) {
      if (/Unable to find element in cloned iframe|Error finding the/i.test(String(error?.message || error)) || !el.isConnected) {
        throw Object.assign(new Error('detached'), { zsDetached: true });
      }
      throw error;
    } finally {
      cleanup.forEach(fn => { try { fn(); } catch {} });
    }
  }

  async function renderSnapshot(entry, settings, options) {
    if (!entry.snapshot) throw new Error('部分已选内容已移出页面，请滑回原位置后重试。');
    const host = document.createElement('div');
    host.style.cssText = `position:fixed;left:-99999px;top:0;width:${entry.width || 660}px;background:${entry.background || '#fff'};pointer-events:none;z-index:-1;`;
    const snapClone = entry.snapshot.cloneNode(true);
    host.append(snapClone);
    document.body.append(host);
    try {
      return await renderOnce(snapClone, settings, {
        ...options,
        background: entry.background,
        info: entry.info,
        metrics: entry.metrics,
        isComment: entry.isComment,
        isReply: entry.isReply,
        extAuthor: entry.extAuthorSnapshot ? entry.extAuthorSnapshot.cloneNode(true) : null
      });
    } finally {
      host.remove();
    }
  }

  // ---------- compose & editorial framing ----------
  function roundedRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
  }

  function wrapLines(ctx, text, maxWidth) {
    const lines = [];
    let line = '';
    for (const ch of text) {
      const test = line + ch;
      if (line && ctx.measureText(test).width > maxWidth) {
        lines.push(line);
        line = ch;
      } else {
        line = test;
      }
    }
    if (line) lines.push(line);
    return lines.slice(0, 4);
  }

  function composeCard(captures, settings) {
    const scale = captures[0].scale;
    const background = captures[0].background;
    const color = captures[0].color;
    const dark = isDark(background);
    const ink = dark ? '#e8eaf0' : '#121212';
    const sub = dark ? 'rgba(232,234,240,.62)' : '#8590a6';
    const inset = Math.round(24 * scale);
    const width = Math.max(...captures.map(c => c.canvas.width));
    const measure = document.createElement('canvas').getContext('2d');
    const titleFont = `700 ${Math.round(19.5 * scale)}px ${FONT}`;
    const titleLine = Math.round(29 * scale);
    const titleTopPad = Math.round(26 * scale);
    const metricsH = Math.round(36 * scale);
    const dividerH = Math.max(1, Math.round(scale));

    let y = 0;
    const seenTitles = new Set();
    const blocks = captures.map((c, i) => {
      const block = { c, titleLines: [], titleY: 0, dividerY: 0, y: 0, metricsY: 0 };
      if (i > 0) {
        block.dividerY = y;
        y += dividerH;
      }
      if (c.title && !seenTitles.has(c.title)) {
        seenTitles.add(c.title);
        measure.font = titleFont;
        block.titleLines = wrapLines(measure, c.title, width - inset * 2);
        block.titleY = y;
        y += titleTopPad + block.titleLines.length * titleLine + Math.round(2 * scale);
      }
      block.y = y;
      y += c.canvas.height;
      if (settings.showMetrics && c.metrics) {
        block.metricsY = y;
        y += metricsH;
      }
      return block;
    });

    const card = document.createElement('canvas');
    card.width = width;
    card.height = Math.max(1, y);
    const ctx = card.getContext('2d');
    if (!ctx) throw new Error('浏览器无法创建图片，请关闭部分标签页后重试。');

    ctx.fillStyle = background;
    ctx.fillRect(0, 0, card.width, card.height);

    blocks.forEach((b, i) => {
      if (i > 0) {
        const lineInset = b.c.isComment && b.c.isReply ? Math.round(44 * scale) : inset;
        ctx.fillStyle = dark ? 'rgba(255,255,255,.10)' : 'rgba(18,18,18,.07)';
        ctx.fillRect(lineInset, b.dividerY, Math.max(1, width - lineInset - inset), dividerH);
      }
      if (b.titleLines.length) {
        ctx.fillStyle = ink;
        ctx.font = titleFont;
        ctx.textBaseline = 'middle';
        b.titleLines.forEach((line, n) => {
          ctx.fillText(line, inset, b.titleY + titleTopPad + n * titleLine + titleLine / 2);
        });
      }
      ctx.drawImage(b.c.canvas, 0, b.y);
      if (b.metricsY) {
        ctx.fillStyle = sub;
        ctx.font = `500 ${Math.round(13 * scale)}px ${FONT}`;
        ctx.textBaseline = 'middle';
        ctx.fillText(b.c.metrics, inset, b.metricsY + metricsH / 2 - Math.round(4 * scale));
      }
    });

    return { canvas: card, scale, background, color, dark };
  }

  function drawMark(ctx, x, y, size) {
    ctx.save();
    ctx.fillStyle = '#056de8';
    roundedRect(ctx, x, y, size, size, size * 0.24);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = `700 ${size * 0.72}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('知', x + size / 2, y + size / 2 + size * 0.04);
    ctx.restore();
  }

  function frameImage(capture, settings, sourceUrl) {
    const { canvas: card, scale, background, dark } = capture;
    const padding = settings.background === 'plain' ? 0 : Math.round(FRAME_PADDING * scale);
    const hasWatermark = Boolean((settings.watermark || '').trim());
    const footer = settings.showSource || hasWatermark ? Math.round((padding ? 48 : 44) * scale) : 0;
    const out = document.createElement('canvas');
    out.width = card.width + padding * 2;
    out.height = card.height + padding * 2 + footer;
    if (out.width > 16384 || out.height > 16384 || out.width * out.height > 27000000) {
      throw new Error('截图尺寸过大，请选择 1× 清晰度或分段导出。');
    }
    const ctx = out.getContext('2d');
    if (!ctx) throw new Error('浏览器无法创建图片，请关闭部分标签页后重试。');

    const mist = settings.background === 'mist';
    if (settings.background === 'plain') {
      ctx.fillStyle = background;
    } else {
      const g = ctx.createLinearGradient(0, 0, out.width, out.height);
      g.addColorStop(0, mist ? '#faf3ed' : '#253049');
      g.addColorStop(0.52, mist ? '#f2eef5' : '#1a2237');
      g.addColorStop(1, mist ? '#e8eef8' : '#111727');
      ctx.fillStyle = g;
    }
    ctx.fillRect(0, 0, out.width, out.height);

    const radius = padding ? 18 * scale : 0;
    if (padding) {
      // Soft ambient radial glows modeled after Xshots editorial backdrop.
      const glow = ctx.createRadialGradient(
        out.width * 0.16, 0, 0,
        out.width * 0.16, 0, Math.max(out.width, out.height) * 0.85
      );
      glow.addColorStop(0, mist ? '#ffffffb8' : '#8da3dc24');
      glow.addColorStop(1, '#ffffff00');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, out.width, out.height);

      const glow2 = ctx.createRadialGradient(
        out.width * 0.88, out.height, 0,
        out.width * 0.88, out.height, Math.max(out.width, out.height) * 0.65
      );
      glow2.addColorStop(0, mist ? '#dce7ff55' : '#4a68b81a');
      glow2.addColorStop(1, '#ffffff00');
      ctx.fillStyle = glow2;
      ctx.fillRect(0, 0, out.width, out.height);

      // Dual-layer elevation shadow.
      ctx.save();
      ctx.shadowColor = mist ? '#4a506824' : '#05091470';
      ctx.shadowBlur = 34 * scale;
      ctx.shadowOffsetY = 12 * scale;
      roundedRect(ctx, padding, padding, card.width, card.height, radius);
      ctx.fillStyle = background;
      ctx.fill();
      ctx.shadowColor = mist ? '#4a506810' : '#0509142e';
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
      ctx.strokeStyle = settings.background === 'midnight' ? 'rgba(255,255,255,.10)' : 'rgba(24,30,48,.06)';
      ctx.stroke();
      ctx.restore();
    }

    if (footer) {
      const footerY = padding + card.height + footer / 2 + (padding ? 4 * scale : 0);
      const insetX = padding ? padding + 4 * scale : 24 * scale;
      const rightEdge = padding ? padding + card.width - 4 * scale : out.width - insetX;
      const ink = settings.background === 'midnight' ? 'rgba(208,216,236,.78)'
        : settings.background === 'plain' ? (dark ? 'rgba(232,234,240,.62)' : 'rgba(18,18,18,.56)')
          : 'rgba(92,86,84,.82)';

      if (!padding) {
        ctx.fillStyle = dark ? 'rgba(255,255,255,.12)' : 'rgba(18,18,18,.08)';
        ctx.fillRect(insetX, padding + card.height, Math.max(1, out.width - insetX * 2), Math.max(1, Math.round(scale)));
      }

      ctx.save();
      ctx.textBaseline = 'middle';
      const watermark = card.width >= 320 * scale ? (settings.watermark || '').trim() : '';
      ctx.font = `500 ${11 * scale}px ${FONT}`;
      const wmWidth = watermark ? Math.min(ctx.measureText(watermark).width, card.width * 0.42) : 0;

      if (settings.showSource) {
        const icon = 13.5 * scale;
        drawMark(ctx, insetX, footerY - icon / 2, icon);
        const textX = insetX + icon + 7 * scale;
        ctx.fillStyle = ink;
        ctx.textAlign = 'left';
        ctx.font = `500 ${11.5 * scale}px ${FONT}`;
        const source = sourceUrl ? sourceUrl.replace(/^https?:\/\//, '') : '来源：知乎';
        ctx.fillText(source, textX, footerY, Math.max(80 * scale, rightEdge - textX - (wmWidth ? wmWidth + 16 * scale : 0)));
      }

      if (watermark) {
        ctx.fillStyle = ink;
        ctx.globalAlpha = 0.76;
        ctx.font = `500 ${11 * scale}px ${FONT}`;
        ctx.textAlign = 'right';
        ctx.fillText(watermark, rightEdge, footerY, card.width * 0.42);
      }
      ctx.restore();
    }
    return out;
  }

  // ---------- clipboard & export ----------
  function canvasToPngBlob(canvas) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('图片编码失败，请关闭部分标签页后重试。')), 'image/png');
    });
  }

  async function copyPngToClipboard(blob) {
    if (document.hasFocus() && navigator.clipboard?.write && typeof ClipboardItem === 'function') {
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        return;
      } catch {
        // Fall back to offscreen writer when page focus or gesture activation is unavailable.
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

  function friendly(error, fallback) {
    console.warn('[Xshots:zhihu]', error);
    return /Extension context invalidated|Receiving end does not exist/i.test(error?.message || '')
      ? '插件已更新，请刷新知乎页面后再试。'
      : (error?.message || fallback);
  }

  async function exportOne(el, button) {
    if (busy) { toast('正在生成截图，请稍候。'); return; }
    busy = true;
    button?.setAttribute('aria-busy', 'true');
    try {
      const settings = normalizeSettings((await chrome.storage.local.get('settings')).settings);
      toast('正在生成高清截图…', false, 60000);
      const capture = await renderItem(el, settings);
      const card = composeCard([capture], settings);
      const canvas = frameImage(card, settings, capture.info.url);
      await copyPngToClipboard(await canvasToPngBlob(canvas));
      toast(capture.scale < settings.scale ? '已复制到剪贴板 · 长图已自动调整清晰度' : '已复制到剪贴板，可直接粘贴');
    } catch (error) {
      toast(friendly(error, '截图失败，请刷新页面后重试。'), true, 8000);
    } finally {
      busy = false;
      button?.removeAttribute('aria-busy');
      syncSelectionUI();
    }
  }

  async function exportSelected() {
    if (busy) { toast('正在生成截图，请稍候。'); return; }
    const entries = orderedSelected();
    if (!entries.length) {
      toast('请先点击回答或评论右上角的「+」选择要合并的内容。');
      return;
    }
    if (entries.length === 1 && entries[0].el?.isConnected) {
      const el = entries[0].el;
      const btn = hostToolbars.get(el)?.querySelector('[data-zs-export]');
      await exportOne(el, btn);
      clearSelection();
      return;
    }

    busy = true;
    syncSelectionUI();
    try {
      const settings = normalizeSettings((await chrome.storage.local.get('settings')).settings);
      let maxContentWidth = 0;
      let totalHeight = 0;

      for (const entry of entries) {
        const target = entry.el?.isConnected ? entry.el : entry.snapshot;
        if (!target) throw new Error('部分已选内容已滑出页面，请滑回原位置后重试。');
        if (!entry.isComment && isCollapsedItem(target)) {
          throw new Error('请先点「阅读全文」展开所有已选内容，再合并截图。');
        }
        if (entry.el?.isConnected) {
          const r = entry.el.getBoundingClientRect();
          entry.width = Math.ceil(r.width);
          entry.height = Math.ceil(r.height);
        }
        maxContentWidth = Math.max(maxContentWidth, entry.width || 620);
        totalHeight += (entry.height || 160) + 56;
      }

      // Unify width across answers + comments so merged cards align edge-to-edge cleanly.
      const unifiedWidth = Math.max(maxContentWidth + 48, 420);
      const pad = settings.background === 'plain' ? 0 : FRAME_PADDING;
      const scale = captureScale(unifiedWidth + pad * 2, totalHeight + pad * 2 + 64, settings.scale);

      toast(`正在合并生成 ${entries.length} 条截图…`, false, 120000);
      entries.forEach(entry => {
        if (entry.el?.isConnected) prefetchHostAssets(entry.el);
      });

      const captures = [];
      const seenTitles = new Set();
      for (const entry of entries) {
        const entryInfo = entry.el?.isConnected ? itemInfo(entry.el) : entry.info;
        const suppressSyntheticTitle = Boolean(entryInfo?.title && seenTitles.has(entryInfo.title));
        if (entryInfo?.title) seenTitles.add(entryInfo.title);
        const opts = { forcedScale: scale, targetWidth: unifiedWidth, suppressSyntheticTitle };
        if (entry.el?.isConnected) {
          captures.push(await renderItem(entry.el, settings, opts));
        } else {
          captures.push(await renderSnapshot(entry, settings, opts));
        }
      }

      const card = composeCard(captures, settings);
      const sourceUrl = captures.find(c => !c.isComment)?.info?.url || captures[0]?.info?.url || '';
      const canvas = frameImage(card, settings, sourceUrl);
      await copyPngToClipboard(await canvasToPngBlob(canvas));
      const n = entries.length;
      clearSelection();
      toast(scale < settings.scale ? `已复制 ${n} 条合并截图 · 长图已自动调整清晰度` : `已复制 ${n} 条合并截图，可直接粘贴`);
    } catch (error) {
      toast(friendly(error, '合并截图失败，请刷新页面后重试。'), true, 8000);
    } finally {
      busy = false;
      syncSelectionUI();
    }
  }

  // ---------- popup bridge ----------
  function visibleItem() {
    return [...document.querySelectorAll(ITEM)]
      .filter(el => !el.parentElement?.closest(ITEM) && !isHiddenElement(el))
      .map(el => {
        const r = el.getBoundingClientRect();
        const vis = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
        return {
          el,
          score: vis && r.right > 0 && r.left < innerWidth
            ? vis / Math.min(r.height, innerHeight) - Math.abs(r.top) / 100000
            : 0
        };
      })
      .filter(i => i.score > 0)
      .sort((a, b) => b.score - a.score)[0]?.el;
  }

  chrome.runtime.onMessage.addListener((payload, _sender, respond) => {
    if (payload?.type === 'XS_STATUS') {
      const count = [...document.querySelectorAll(ITEM)]
        .filter(el => !el.parentElement?.closest(ITEM) && !isHiddenElement(el)).length;
      respond({ ok: true, count, selectedCount: selected.size, busy });
    } else if (payload?.type === 'XS_EXPORT_VISIBLE') {
      if (busy) { respond({ ok: false, error: '正在生成截图，请稍候。' }); return; }
      if (selected.size > 1) { respond({ ok: true }); void exportSelected(); return; }
      const el = visibleItem();
      if (!el) { respond({ ok: false, error: '当前画面没有回答或文章，请滚动到内容位置。' }); return; }
      respond({ ok: true });
      const btn = hostToolbars.get(el)?.querySelector('[data-zs-export]');
      void exportOne(el, btn);
    }
  });

  // ---------- observers ----------
  let scheduled = false;
  function scheduleAddButtons(delay = 220) {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      addButtons();
    }, delay);
  }

  function isOwnUiNode(node) {
    return node?.nodeType === 1 && (
      node.hasAttribute('data-zs-ui') ||
      node.hasAttribute('data-zs-toolbar') ||
      node.hasAttribute('data-zs-toast-host') ||
      node.hasAttribute('data-zs-dock-host')
    );
  }

  const observer = new MutationObserver(records => {
    const relevant = records.some(r =>
      [...r.addedNodes, ...r.removedNodes].some(n => !isOwnUiNode(n))
    );
    if (relevant) scheduleAddButtons(220);
  });
  observer.observe(document.body, { childList: true, subtree: true });
  window.addEventListener('scroll', () => scheduleAddButtons(280), { passive: true });
  window.addEventListener('resize', () => scheduleAddButtons(220), { passive: true });
  addButtons();
})();
