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
            callback(null, new Error('FeedCheck was reloaded — refresh this page (F5)'));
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

  // A FeedCheck panel sits inside X's post, and X opens the post on any click in it. Keep clicks in the panel.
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
    return { url: href ? `https://x.com${href}` : location.href, author, text };
  }

  // ── Per-tweet widget creation ──────────────────────────────────────

  function createWidget(tweetEl) {
    const tweetText = extractTweetText(tweetEl);
    if (!tweetText || tweetText.length < 5) return;

    const actionBar = tweetEl.querySelector(ACTION_BAR_SELECTOR);
    if (!actionBar) return;

    const wrapper = makeWrapper();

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
    safeRuntimeSendMessage({ type: 'FEEDCHECK_PREDICT', tweetText }, (response, err) => {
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
        const widget = new FeedCheckTweetWidget(wrapper, response.data, extractPostMeta(tweetEl, tweetText), safeRuntimeSendMessage);
        widgetMap.set(tweetEl, widget);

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

  // ── Finished canvas checks ─────────────────────────────────────────

  const CHECK_WORDS = {
    done: 'Check done', partial: 'Check done, with gaps', unfinished: 'Check could not finish',
    failed: 'Check failed', stopped: 'Check stopped', gone: 'Check removed from the canvas', question: 'Check is waiting on you',
  };

  function showCheckNews() {
    safeRuntimeSendMessage({ type: 'FEEDCHECK_CANVAS_NEWS' }, (response, err) => {
      if (err || !response || !response.data) return;
      response.data.forEach((n, i) => {
        const toast = document.createElement('div');
        toast.className = 'fc-check-toast';
        toast.style.bottom = `${120 + i * 150}px`;
        const head = document.createElement('div');
        head.className = 'fc-check-head';
        head.textContent = `${CHECK_WORDS[n.kind] || 'Check update'} · ${n.boardName}`;
        const claim = document.createElement('div');
        claim.className = 'fc-check-claim';
        claim.textContent = n.claim;
        toast.appendChild(head);
        toast.appendChild(claim);
        if (n.summary) {
          const sum = document.createElement('div');
          sum.className = 'fc-check-summary';
          sum.textContent = n.summary.length > 220 ? `${n.summary.slice(0, 220)}…` : n.summary;
          toast.appendChild(sum);
        }
        const row = document.createElement('div');
        row.className = 'fc-check-actions';
        const open = document.createElement('a');
        open.className = 'fc-btn';
        open.href = n.open;
        open.target = '_blank';
        open.rel = 'noopener';
        open.textContent = 'Open board';
        const close = document.createElement('button');
        close.className = 'fc-btn fc-btn-quiet';
        close.textContent = 'Close';
        const remove = () => toast.parentNode && toast.parentNode.removeChild(toast);
        close.addEventListener('click', remove);
        open.addEventListener('click', remove);
        row.appendChild(open);
        row.appendChild(close);
        toast.appendChild(row);
        document.body.appendChild(toast);
      });
    });
  }

  // ── Tweet processing ───────────────────────────────────────────────

  function processTweet(tweetEl) {
    if (tweetEl.hasAttribute(PROCESSED_ATTR)) return;
    tweetEl.setAttribute(PROCESSED_ATTR, 'true');
    if (!settings.enabled) return;
    if (isReplyTweet(tweetEl)) return;
    if (isReplyOnPostPage(tweetEl)) return;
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

  function init() {
    loadSettings();

    mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
    });

    scanForTweets();
    initSessionWidget();

    window.addEventListener('scroll', debouncedScan, { passive: true });

    // Periodically refresh session widget (every 10s)
    setInterval(refreshSessionWidget, 10000);

    // Finished canvas checks, shown while scrolling (every 10s)
    showCheckNews();
    setInterval(showCheckNews, 10000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
