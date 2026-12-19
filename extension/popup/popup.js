const DEFAULT_SETTINGS = {
  enabled: true,
  autoExpand: false,
  apiEndpoint: '',
  apiKey: '',
};

const els = {
  enabled: document.getElementById('enabled'),
  autoExpand: document.getElementById('autoExpand'),
  apiKey: document.getElementById('apiKey'),
  apiEndpoint: document.getElementById('apiEndpoint'),
  statusDot: document.getElementById('statusDot'),
  statusText: document.getElementById('statusText'),
  resetBtn: document.getElementById('resetBtn'),
  statTweets: document.getElementById('statTweets'),
  statHype: document.getElementById('statHype'),
  statSubstance: document.getElementById('statSubstance'),
};

function setStatus(kind, text) {
  els.statusDot.className = 'dot' + (kind === 'on' ? ' on' : kind === 'warn' ? ' warn' : ' off');
  els.statusText.textContent = text;
}

function updateStatus(settings) {
  if (!settings.enabled) {
    setStatus('off', 'Off');
    return;
  }
  // Same order the service worker uses: own server first, then Claude key, then keywords.
  if (settings.apiEndpoint) {
    setStatus('on', 'Your own server');
    return;
  }
  if (settings.apiKey) {
    setStatus('on', 'Claude mode');
    return;
  }
  setStatus('on', 'Keyword mode (free)');
}

function loadSettings() {
  chrome.runtime.sendMessage({ type: 'FEEDCHECK_GET_SETTINGS' }, (response) => {
    const settings = { ...DEFAULT_SETTINGS, ...(response?.data || {}) };
    els.enabled.checked = settings.enabled;
    els.autoExpand.checked = settings.autoExpand;
    els.apiKey.value = settings.apiKey;
    els.apiEndpoint.value = settings.apiEndpoint;
    updateStatus(settings);
  });
}

function saveSettings() {
  const settings = {
    enabled: els.enabled.checked,
    autoExpand: els.autoExpand.checked,
    apiKey: els.apiKey.value.trim(),
    apiEndpoint: els.apiEndpoint.value.trim().replace(/\/$/, ''),
  };
  chrome.storage.sync.set({ feedcheck_settings: settings }, () => updateStatus(settings));
}

function loadSession() {
  chrome.runtime.sendMessage({ type: 'FEEDCHECK_GET_SESSION' }, (response) => {
    if (!response || !response.data) return;
    const d = response.data;
    els.statTweets.textContent = d.tweetCount || 0;
    els.statHype.textContent = `${d.hypeShare || 0}%`;
    els.statSubstance.textContent = `${d.substanceShare || 0}%`;
  });
}

function resetSession() {
  chrome.runtime.sendMessage({ type: 'FEEDCHECK_RESET_SESSION' }, (response) => {
    if (response && response.data) {
      els.statTweets.textContent = 0;
      els.statHype.textContent = '—';
      els.statSubstance.textContent = '—';
    }
  });
}

els.enabled.addEventListener('change', saveSettings);
els.autoExpand.addEventListener('change', saveSettings);
els.apiKey.addEventListener('input', saveSettings);
els.apiEndpoint.addEventListener('change', saveSettings);
els.resetBtn.addEventListener('click', resetSession);

// The canvas address and its Cloudflare access token stay on this computer (local storage, not synced).
const canvasEls = {
  url: document.getElementById('canvasUrl'),
  tokenId: document.getElementById('canvasTokenId'),
  tokenSecret: document.getElementById('canvasTokenSecret'),
};
chrome.storage.local.get('feedcheck_canvas', ({ feedcheck_canvas: c }) => {
  for (const k of Object.keys(canvasEls)) canvasEls[k].value = (c && c[k]) || '';
});
function saveCanvas() {
  const c = {};
  for (const k of Object.keys(canvasEls)) c[k] = canvasEls[k].value.trim();
  if (!c.url) delete c.url;   // empty = the default address
  chrome.storage.local.set({ feedcheck_canvas: c });
}
for (const el of Object.values(canvasEls)) el.addEventListener('input', saveCanvas);

loadSettings();
loadSession();
