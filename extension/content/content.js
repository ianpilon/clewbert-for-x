/* global FeedCheckTweetWidget, FeedCheckSessionWidget, chrome */

(function () {
  'use strict';

  const PROCESSED_ATTR = 'data-feedcheck';
  const TWEET_SELECTOR = 'article[data-testid="tweet"]';
  const TWEET_TEXT_SELECTOR = '[data-testid="tweetText"]';
  const ACTION_BAR_SELECTOR = '[role="group"]';

  function isReplyTweet(article) {
    const ctx = article.querySelector('[data-testid="socialContext"]');
    if (!ctx) return false;
    const t = (ctx.textContent || '').toLowerCase().replace(/\s+/g, ' ').trim();
    return t.includes('replying to');
  }

  // On a post's own page (/status/ID), only the main post is analyzed, not the replies.
  // The main post's time link points to that same ID.
  function isReplyOnPostPage(article) {
    const m = location.pathname.match(/\/status\/(\d+)/);
    if (!m) return false;
    const time = article.querySelector('a[href*="/status/"] time');
    const href = time ? time.closest('a').getAttribute('href') || '' : '';
    return !href.endsWith('/status/' + m[1]);
  }

  // X marks ads with a small "Ad" label beside the author name, outside the post text.
  function isAdTweet(article) {
    for (const span of article.querySelectorAll('span')) {
      if (span.children.length) continue;
      const t = span.textContent.trim();
      if ((t === 'Ad' || t === 'Promoted') && !span.closest(TWEET_TEXT_SELECTOR)) return true;
    }
    return false;
  }

  let settings = { enabled: true, autoExpand: false };
  const widgetMap = new WeakMap();
  let sessionWidget = null;

  function safeRuntimeSendMessage(message, callback) {
    try {
      if (!chrome.runtime || !chrome.runtime.id) {
        callback(null, new Error('Extension unavailable'));
        return;
      }
      chrome.runtime.sendMessage(message, (response) => {
        const le = chrome.runtime.lastError;
        if (le) {
          const msg = le.message || String(le);
          if (/context invalidated|extension context/i.test(msg)) {
            callback(null, new Error('Clewbert for X was reloaded: refresh this page'));
            return;
          }
          callback(null, new Error(msg));
          return;
        }
        callback(response, null);
      });
    } catch (e) {
      callback(null, e instanceof Error ? e : new Error(String(e)));
    }
  }

  function loadSettings() {
    safeRuntimeSendMessage({ type: 'FEEDCHECK_GET_SETTINGS' }, (response, err) => {
      if (err || !response || !response.data) return;
      settings = { ...settings, ...response.data };
    });
  }

  chrome.storage.onChanged.addListener((changes) => {
    try {
      if (!chrome.runtime || !chrome.runtime.id) return;
      if (changes.feedcheck_settings) {
        settings = { ...settings, ...changes.feedcheck_settings.newValue };
      }
    } catch (e) { /* invalid context */ }
  });

  function extractTweetText(tweetEl) {
    const textEl = tweetEl.querySelector(TWEET_TEXT_SELECTOR);
    if (!textEl) return null;
    return textEl.innerText.trim();
  }

  // A panel sits inside X's post, and X opens the post on any click in it. Keep clicks in the panel.
  function makeWrapper() {
    const wrapper = document.createElement('div');
    wrapper.className = 'fc-wrapper';
    for (const ev of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup']) {
      wrapper.addEventListener(ev, (e) => e.stopPropagation());
    }
    return wrapper;
  }

  // The post's own address and author, for cards saved to the canvas.
  function extractPostMeta(tweetEl, text) {
    const time = tweetEl.querySelector('a[href*="/status/"] time');
    const href = time ? time.closest('a').getAttribute('href') : '';
    const nameEl = tweetEl.querySelector('[data-testid="User-Name"]');
    const author = nameEl ? nameEl.innerText.split('\n').filter(Boolean).slice(0, 2).join(' ') : '';
    // the picture for the board's link card: the post's first photo, else the author's picture
    const photo = extractImages(tweetEl)[0];
    const avatar = tweetEl.querySelector('[data-testid="Tweet-User-Avatar"] img');
    const image = photo || (avatar ? avatar.src.replace('_normal', '_400x400') : '');
    const handle = href ? href.split('/')[1] : '';
    return { url: href ? `https://x.com${href}` : location.href, author, handle, text, image };
  }

  // The post's pictures (not the author's avatar), at a size a model can read, for Claude mode.
  function extractImages(tweetEl) {
    return [...tweetEl.querySelectorAll('[data-testid="tweetPhoto"] img')]
      .map(img => img.src)
      .filter(src => /^https:\/\/pbs\.twimg\.com\/media\//.test(src))
      .map(src => src.replace(/name=[a-z0-9]+/, 'name=medium'))
      .slice(0, 2);
  }

  // X's own "Paid partnership" label (a link under the post, outside its text): paid promotion, stated by X
  function isPaidPartnership(tweetEl) {
    return [...tweetEl.querySelectorAll('a span')].some(s => !s.children.length
      && s.textContent.trim() === 'Paid partnership' && !s.closest(TWEET_TEXT_SELECTOR));
  }

  // Your own posts and replies are not judged: you know what you meant.
  function isOwnPost(tweetEl) {
    const me = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
    const time = tweetEl.querySelector('a[href*="/status/"] time');
    if (!me || !time) return false;
    const mine = (me.getAttribute('href') || '').split('/')[1] || '';
    const author = (time.closest('a').getAttribute('href') || '').split('/')[1] || '';
    return !!mine && mine.toLowerCase() === author.toLowerCase();
  }

  // ── Per-tweet widget creation ──────────────────────────────────────

  function createWidget(tweetEl, oldWrapper) {
    const tweetText = extractTweetText(tweetEl);
    if (!tweetText || tweetText.length < 5) return;

    const actionBar = tweetEl.querySelector(ACTION_BAR_SELECTOR);
    if (!actionBar) return;

    if (oldWrapper && oldWrapper.parentNode) oldWrapper.parentNode.removeChild(oldWrapper);
    const wrapper = makeWrapper();
    const cut = !!tweetEl.querySelector('[data-testid="tweet-text-show-more-link"]');

    // Loading state
    const loading = document.createElement('div');
    loading.className = 'fc-tweet-widget fc-loading';

    const loadCompact = document.createElement('div');
    loadCompact.className = 'fc-compact';
    const loadDot = document.createElement('span');
    loadDot.className = 'fc-stress-dot fc-stress-loading';
    const loadText = document.createElement('span');
    loadText.className = 'fc-verdict fc-verdict-loading';
    loadText.textContent = 'Analyzing...';
    loadCompact.appendChild(loadDot);
    loadCompact.appendChild(loadText);
    loading.appendChild(loadCompact);
    wrapper.appendChild(loading);

    actionBar.parentNode.insertBefore(wrapper, actionBar.nextSibling);

    // Fetch prediction
    const post = extractPostMeta(tweetEl, tweetText);
    const paid = isPaidPartnership(tweetEl);
    const doubt = {   // reasons a score may be off: the bars for this post are drawn faint
      cut,
      short: tweetText.split(/\s+/).length < 12,
      video: !!tweetEl.querySelector('[data-testid="videoPlayer"], [data-testid="videoComponent"]'),
    };
    safeRuntimeSendMessage({ type: 'FEEDCHECK_PREDICT', tweetText, images: extractImages(tweetEl), who: { author: post.author, handle: post.handle, url: post.url, paid } }, (response, err) => {
      // Remove loading
      if (loading.parentNode) loading.parentNode.removeChild(loading);

      if (err) {
        showError(wrapper, err.message || 'Extension error — reload page');
        return;
      }
      if (response && response.error) {
        showError(wrapper, response.error);
        return;
      }
      if (response && response.data) {
        const widget = new FeedCheckTweetWidget(wrapper, { ...response.data, cut, doubt, paid }, post, safeRuntimeSendMessage);
        if (post.handle) {   // the account's promo history, once there is enough of it
          safeRuntimeSendMessage({ type: 'FEEDCHECK_ACCOUNT', handle: post.handle }, (r) => { if (r && r.data) widget.setAccount(post.handle, r.data); });
        }
        widgetMap.set(tweetEl, widget);
        widgetsByUrl.set(post.url, widget);
        applyCheckState(widget);
        watchForMatch(wrapper, widget, post);
        if (sessionStorage.getItem('fc_view_result') === post.url) {   // arrived here from "View result"
          sessionStorage.removeItem('fc_view_result');
          widget.showResult();
          tweetEl.scrollIntoView({ block: 'start', behavior: 'smooth' });
        }

        // Cut off at "Show more": judge again once the whole post is open
        if (cut && !tweetEl.dataset.fcWatch) {
          tweetEl.dataset.fcWatch = '1';
          tweetEl.addEventListener('click', (e) => {
            if (!e.target.closest('[data-testid="tweet-text-show-more-link"]')) return;
            setTimeout(() => {
              const full = extractTweetText(tweetEl);
              if (full && full.length > tweetText.length + 20) createWidget(tweetEl, wrapper);
            }, 800);
          }, true);
        }

        // If auto-expand, open the detail
        if (settings.autoExpand) {
          widget.toggle();
        }

        // Refresh session widget
        refreshSessionWidget();
      } else {
        showError(wrapper, 'No data — reload page');
      }
    });
  }

  // Ads are not analyzed or counted in the session: they only get a red pill.
  function createAdWidget(tweetEl) {
    const actionBar = tweetEl.querySelector(ACTION_BAR_SELECTOR);
    if (!actionBar) return;

    const wrapper = makeWrapper();
    const box = document.createElement('div');
    box.className = 'fc-tweet-widget fc-viewpoints fc-ad';
    const label = document.createElement('span');
    label.className = 'fc-vp-label';
    label.textContent = 'Viewpoints';
    const row = document.createElement('div');
    row.className = 'fc-pill-row';
    const pill = document.createElement('span');
    pill.className = 'fc-vp-pill fc-vp-pill-ad';
    pill.textContent = 'advertisement';
    row.appendChild(pill);
    box.appendChild(label);
    box.appendChild(row);
    wrapper.appendChild(box);
    actionBar.parentNode.insertBefore(wrapper, actionBar.nextSibling);
  }

  function showError(container, message) {
    const errEl = document.createElement('div');
    errEl.className = 'fc-error';
    errEl.textContent = message;
    container.appendChild(errEl);
  }

  function cleanupRemovedTweet(article) {
    const widget = widgetMap.get(article);
    if (widget && typeof widget.dispose === 'function') {
      widget.dispose();
    }
    try { widgetMap.delete(article); } catch (e) { /* ignore */ }
  }

  // ── Session widget ─────────────────────────────────────────────────

  function initSessionWidget() {
    if (sessionWidget) return;
    if (typeof FeedCheckSessionWidget === 'undefined') return;
    sessionWidget = new FeedCheckSessionWidget();
    refreshSessionWidget();
  }

  function refreshSessionWidget() {
    if (!sessionWidget) return;
    safeRuntimeSendMessage({ type: 'FEEDCHECK_GET_SESSION' }, (response, err) => {
      if (err || !response || !response.data) return;
      sessionWidget.update(response.data);
    });
  }

  // ── Which of your watched boards a post fits: asked once you have looked at it for a moment ──

  const DWELL_MS = 1500;   // a post you stop on, not one you scroll straight past

  function watchForMatch(wrapper, widget, post) {
    let timer = null;
    const ask = (retry) => {
      widget.setMatch({ pending: true });
      safeRuntimeSendMessage({ type: 'FEEDCHECK_MATCH', post }, (response, err) => {
        const m = response && response.data;
        if (err || !m || m.skipped) { widget.setMatch(null); return; }
        if (m.busy && !retry) { setTimeout(() => ask(true), 20000); return; }   // the voice or another post had the model: once more
        widget.setMatch(m);
      });
    };
    const io = new IntersectionObserver((entries) => {
      const seen = entries.some(e => e.isIntersecting);
      clearTimeout(timer);
      if (!seen) return;
      timer = setTimeout(() => { io.disconnect(); ask(false); }, DWELL_MS);
    }, { threshold: 0.6 });
    io.observe(wrapper);
  }

  // ── Canvas checks: state in every panel, the corner meter, and a note when one ends ──

  const widgetsByUrl = new Map();   // post address -> its panel
  let checkState = { running: [], done: [] };

  const CHECK_WORDS = {   // a job's end: a fact-check or your own request
    done: 'Done', partial: 'Done, with gaps', unfinished: 'Could not finish',
    failed: 'Failed', stopped: 'Stopped', gone: 'Removed from the canvas',
  };

  function checkFor(url) {
    const r = checkState.running.find(c => c.postUrl === url);
    if (r) return { kind: r.question ? 'waiting' : 'running', ...r };
    const d = [...checkState.done].reverse().find(c => c.postUrl === url);
    return d ? { kind: 'done', word: CHECK_WORDS[d.status] || 'Ended', ...d } : null;
  }

  function applyCheckState(widget) {
    const c = checkFor(widget.post.url);
    if (c) widget.setCheck(c);
  }

  // "View result": the post the check started from, with the result open under it
  function viewResult(url) {
    const w = widgetsByUrl.get(url);
    if (w && w.el && w.el.isConnected) {
      w.showResult();
      w.el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return;
    }
    sessionStorage.setItem('fc_view_result', url);
    location.href = url;
  }

  function showCheckToast(d) {
    const toast = document.createElement('div');
    toast.className = 'fc-check-toast';
    const head = document.createElement('div');
    head.className = 'fc-check-head';
    head.textContent = `${CHECK_WORDS[d.status] || 'Ended'}${d.verdict ? `: ${d.verdict}` : ''} · ${d.boardName}`;
    const claim = document.createElement('div');
    claim.className = 'fc-check-claim';
    claim.textContent = d.claim;
    toast.appendChild(head);
    toast.appendChild(claim);
    const row = document.createElement('div');
    row.className = 'fc-check-actions';
    const remove = () => toast.parentNode && toast.parentNode.removeChild(toast);
    const view = document.createElement('button');
    view.className = 'fc-btn';
    view.textContent = 'View result';
    view.addEventListener('click', () => { remove(); viewResult(d.postUrl); });
    const open = document.createElement('a');
    open.className = 'fc-btn fc-btn-quiet';
    open.href = d.open;
    open.target = '_blank';
    open.rel = 'noopener';
    open.textContent = `Open ${d.boardName}`;
    open.addEventListener('click', remove);
    const close = document.createElement('button');
    close.className = 'fc-btn fc-btn-quiet';
    close.textContent = 'Close';
    close.addEventListener('click', remove);
    row.appendChild(view);
    row.appendChild(open);
    row.appendChild(close);
    toast.appendChild(row);
    document.body.appendChild(toast);
  }

  function refreshChecks() {
    safeRuntimeSendMessage({ type: 'FEEDCHECK_CHECKS' }, (response, err) => {
      if (err || !response || !response.data) return;
      checkState = response.data;
      for (const w of widgetsByUrl.values()) if (w.el && w.el.isConnected) applyCheckState(w);
      if (sessionWidget) sessionWidget.setChecks(checkState, CHECK_WORDS, viewResult);
      // a finished check gets one note, in the X tab you are looking at
      if (document.visibilityState !== 'visible') return;
      for (const d of checkState.done.filter(x => !x.shown)) {
        showCheckToast(d);
        safeRuntimeSendMessage({ type: 'FEEDCHECK_CHECK_SHOWN', run: d.run }, () => {});
      }
    });
  }

  // ── Tweet processing ───────────────────────────────────────────────

  function processTweet(tweetEl) {
    if (tweetEl.hasAttribute(PROCESSED_ATTR)) return;
    tweetEl.setAttribute(PROCESSED_ATTR, 'true');
    if (!settings.enabled) return;
    if (isReplyTweet(tweetEl)) return;
    if (isReplyOnPostPage(tweetEl)) return;
    if (isOwnPost(tweetEl)) return;
    if (isAdTweet(tweetEl)) {
      createAdWidget(tweetEl);
      return;
    }
    createWidget(tweetEl);
  }

  function scanForTweets() {
    const tweets = document.querySelectorAll(TWEET_SELECTOR);
    tweets.forEach(processTweet);
  }

  const mutationObserver = new MutationObserver((mutations) => {
    let shouldScan = false;
    for (const mutation of mutations) {
      if (mutation.removedNodes && mutation.removedNodes.length > 0) {
        for (const node of mutation.removedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          if (node.matches && node.matches(TWEET_SELECTOR)) {
            cleanupRemovedTweet(node);
          }
          if (node.querySelectorAll) {
            node.querySelectorAll(TWEET_SELECTOR).forEach(cleanupRemovedTweet);
          }
        }
      }
      if (mutation.addedNodes.length > 0) {
        for (const node of mutation.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE) {
            if (node.matches && node.matches(TWEET_SELECTOR)) {
              processTweet(node);
            } else if (node.querySelector) {
              const tweets = node.querySelectorAll(TWEET_SELECTOR);
              if (tweets.length > 0) {
                shouldScan = true;
                break;
              }
            }
          }
        }
      }
    }
    if (shouldScan) {
      requestAnimationFrame(scanForTweets);
    }
  });

  let debounceTimer = null;
  function debouncedScan() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(scanForTweets, 300);
  }

  // Light or dark: follow X's own theme (Light, Dim or Lights out) by reading the
  // page colour, and put fc-light on <html> when it is light. X changes it without a reload.
  function syncTheme() {
    const m = getComputedStyle(document.body).backgroundColor.match(/\d+(\.\d+)?/g);
    if (!m) return;
    const [r, g, b] = m.map(Number);
    const light = (0.299 * r + 0.587 * g + 0.114 * b) > 128;
    document.documentElement.classList.toggle('fc-light', light);
  }

  function init() {
    loadSettings();

    syncTheme();
    const themeObserver = new MutationObserver(syncTheme);
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ['style', 'class'] });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });

    mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
    });

    scanForTweets();
    initSessionWidget();

    window.addEventListener('scroll', debouncedScan, { passive: true });

    // Periodically refresh session widget (every 10s)
    setInterval(refreshSessionWidget, 10000);

    // Canvas checks: panels, corner meter and notes (every 10s, and when you come back to this tab)
    refreshChecks();
    setInterval(refreshChecks, 10000);
    document.addEventListener('visibilitychange', refreshChecks);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
