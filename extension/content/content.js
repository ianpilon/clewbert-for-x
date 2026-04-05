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

  // ── Per-tweet widget creation ──────────────────────────────────────

  function createWidget(tweetEl) {
    const tweetText = extractTweetText(tweetEl);
    if (!tweetText || tweetText.length < 5) return;

    const actionBar = tweetEl.querySelector(ACTION_BAR_SELECTOR);
    if (!actionBar) return;

    const wrapper = document.createElement('div');
    wrapper.className = 'fc-wrapper';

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
        const widget = new FeedCheckTweetWidget(wrapper, response.data);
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

  // ── Tweet processing ───────────────────────────────────────────────

  function processTweet(tweetEl) {
    if (tweetEl.hasAttribute(PROCESSED_ATTR)) return;
    tweetEl.setAttribute(PROCESSED_ATTR, 'true');
    if (!settings.enabled) return;
    if (isReplyTweet(tweetEl)) return;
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
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
