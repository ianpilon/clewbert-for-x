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
  statDoom: document.getElementById('statDoom'),
  statValue: document.getElementById('statValue'),
  statEcho: document.getElementById('statEcho'),
};

function setStatus(kind, text) {
  els.statusDot.className = 'dot' + (kind === 'on' ? ' on' : kind === 'warn' ? ' warn' : ' off');
  els.statusText.textContent = text;
}

function updateStatus(settings, hasBackend) {
  if (!settings.enabled) {
    setStatus('off', 'Off');
    return;
  }
  if (hasBackend ?? !!(settings.apiEndpoint || settings.apiKey)) {
    setStatus('on', 'Backend OK');
    return;
  }
  setStatus('on', 'Heuristic mode');
}

function loadSettings() {
  chrome.runtime.sendMessage({ type: 'FEEDCHECK_GET_SETTINGS' }, (response) => {
    const settings = { ...DEFAULT_SETTINGS, ...(response?.data || {}) };
    els.enabled.checked = settings.enabled;
    els.autoExpand.checked = settings.autoExpand;
    els.apiKey.value = settings.apiKey;
    els.apiEndpoint.value = settings.apiEndpoint;
    updateStatus(settings, response?.hasBackend);
  });
}

function saveSettings() {
  const settings = {
    enabled: els.enabled.checked,
    autoExpand: els.autoExpand.checked,
    apiKey: els.apiKey.value.trim(),
    apiEndpoint: els.apiEndpoint.value.trim().replace(/\/$/, ''),
  };
  chrome.storage.sync.set({ feedcheck_settings: settings }, () => {
    chrome.runtime.sendMessage({ type: 'FEEDCHECK_GET_SETTINGS' }, (r) => {
      updateStatus(settings, r?.hasBackend);
    });
  });
}

function loadSession() {
  chrome.runtime.sendMessage({ type: 'FEEDCHECK_GET_SESSION' }, (response) => {
    if (!response || !response.data) return;
    const d = response.data;
    els.statTweets.textContent = d.tweetCount || 0;
    els.statDoom.textContent = `${d.doomScrollScore || 0}/100`;
    els.statValue.textContent = `${Math.round((d.timeValueRatio || 0) * 100)}%`;
    const vpCount = (d.viewpointsSeen || []).length;
    els.statEcho.textContent = `${Math.round((d.echoChamberScore || 0) * 100)}% (${vpCount}/12)`;
  });
}

function resetSession() {
  chrome.runtime.sendMessage({ type: 'FEEDCHECK_RESET_SESSION' }, (response) => {
    if (response && response.data) {
      els.statTweets.textContent = 0;
      els.statDoom.textContent = '0/100';
      els.statValue.textContent = '—';
      els.statEcho.textContent = '—';
    }
  });
}

els.enabled.addEventListener('change', saveSettings);
els.autoExpand.addEventListener('change', saveSettings);
els.apiKey.addEventListener('change', saveSettings);
els.apiEndpoint.addEventListener('change', saveSettings);
els.resetBtn.addEventListener('click', resetSession);

loadSettings();
loadSession();
