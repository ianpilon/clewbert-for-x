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
    els.statSubstance.textContent = `${d.substanceShare || 0}%`;
  });
}

function resetSession() {
  chrome.runtime.sendMessage({ type: 'FEEDCHECK_RESET_SESSION' }, (response) => {
    if (response && response.data) {
      els.statTweets.textContent = 0;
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

// Chrome lets the extension reach your Clewbert only after you allow that address, once (a click is needed to ask)
const accessLine = document.getElementById('canvasAccess');
const allowBtn = document.getElementById('canvasAllow');
function originOf(url) { try { return new URL(url.trim()).origin; } catch (e) { return ''; } }
function showAccess() {
  const origin = originOf(canvasEls.url.value);
  if (!origin) { accessLine.textContent = 'Enter the address, then allow access.'; allowBtn.hidden = true; return; }
  chrome.permissions.contains({ origins: [`${origin}/*`] }, (ok) => {
    accessLine.textContent = ok ? `Allowed to reach ${origin}` : `Not allowed to reach ${origin} yet`;
    allowBtn.hidden = ok;
  });
}
allowBtn.addEventListener('click', () => {
  const origin = originOf(canvasEls.url.value);
  if (origin) chrome.permissions.request({ origins: [`${origin}/*`] }, showAccess);
});
canvasEls.url.addEventListener('input', showAccess);
chrome.storage.local.get('feedcheck_canvas', showAccess);

loadSettings();
loadSession();


// ── Boards to watch, what you do, also look for, this week ──

let watch = null;
let allBoards = null;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function saveWatch() {
  chrome.runtime.sendMessage({ type: 'FEEDCHECK_WATCH_SET', watch });
}

function loadBoards(cb) {
  if (allBoards) return cb(allBoards);
  chrome.runtime.sendMessage({ type: 'FEEDCHECK_CANVAS_BOARDS' }, (r) => {
    if (!r || r.error || !r.data) return cb(null, (r && r.error) || 'Your boards could not be loaded.');
    allBoards = r.data;
    cb(allBoards);
  });
}

// A search box that lists matching boards; pick(board) is called with {id, name}
function boardSearch(input, results, pick, buttonText) {
  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    results.innerHTML = '';
    if (!q) return;
    loadBoards((boards, err) => {
      if (!boards) { results.appendChild(el('div', 'hint', err)); return; }
      const shown = boards.filter(b => b.name.toLowerCase().includes(q)).slice(0, 6);
      if (!shown.length) results.appendChild(el('div', 'hint', 'No board has that name.'));
      for (const b of shown) {
        const row = el('div', 'pick-row');
        row.appendChild(el('span', '', b.name));
        const btn = el('button', 'pick-btn', buttonText);
        btn.addEventListener('click', () => { pick({ id: b.id, name: b.name }); input.value = ''; results.innerHTML = ''; });
        row.appendChild(btn);
        results.appendChild(row);
      }
    });
  });
}

function drawWatchList() {
  const list = document.getElementById('watchList');
  list.innerHTML = '';
  if (!watch.boards.length) list.appendChild(el('div', 'hint', 'No boards yet. Search below and press Watch.'));
  for (const b of watch.boards) {
    const row = el('div', 'pick-row');
    row.appendChild(el('span', '', b.name));
    const btn = el('button', 'pick-btn quiet', 'Stop');
    btn.addEventListener('click', () => { watch.boards = watch.boards.filter(x => x.id !== b.id); saveWatch(); drawWatchList(); });
    row.appendChild(btn);
    list.appendChild(row);
  }
}

function drawKinds() {
  const box = document.getElementById('kinds');
  box.innerHTML = '';
  const kinds = [
    ['ideas', 'Post ideas', 'Angles for posts of your own'],
    ['leads', 'Leads', 'People with the problem you solve'],
    ['signals', 'Market signals', 'News about competitors, customers, prices or rules'],
  ];
  for (const [key, word, hint] of kinds) {
    const wrap = el('div');
    const row = el('label', 'kind-row');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = watch.wants[key] !== false;
    cb.addEventListener('change', () => { watch.wants = { ...watch.wants, [key]: cb.checked }; saveWatch(); });
    row.appendChild(cb);
    row.appendChild(el('span', '', `${word}: ${hint}`));
    wrap.appendChild(row);
    const d = watch.dest[key];
    const dest = el('div', 'pick-row');
    dest.appendChild(el('span', 'hint', d ? `Add goes to: ${d.name}` : 'Add asks which board, each time'));
    if (d) {
      const clear = el('button', 'pick-btn quiet', 'Ask each time');
      clear.addEventListener('click', () => { watch.dest = { ...watch.dest, [key]: null }; saveWatch(); drawKinds(); });
      dest.appendChild(clear);
    }
    wrap.appendChild(dest);
    const input = el('input', 'text-input');
    input.placeholder = `Board for ${word.toLowerCase()}`;
    const results = el('div');
    boardSearch(input, results, (b) => { watch.dest = { ...watch.dest, [key]: b }; saveWatch(); drawKinds(); }, 'Use');
    wrap.appendChild(input);
    wrap.appendChild(results);
    box.appendChild(wrap);
  }
}

function drawWeek() {
  chrome.runtime.sendMessage({ type: 'FEEDCHECK_WEEK' }, (r) => {
    const box = document.getElementById('week');
    box.innerHTML = '';
    const w = r && r.data;
    if (!w || !w.posts) { box.appendChild(el('div', 'hint', 'Nothing yet this week: posts you stop on are matched as you scroll.')); return; }
    box.appendChild(el('div', 'week-line', `${w.posts} posts matched against your boards in the last 7 days.`));
    box.appendChild(el('div', 'week-title', 'Boards fed'));
    for (const b of w.boards) {
      const who = b.accounts.length ? `, mostly from @${b.accounts.join(', @')}` : '';
      box.appendChild(el('div', 'week-line', `${b.name}: ${b.matched} fit, ${b.saved} added${who}`));
    }
    box.appendChild(el('div', 'week-title', 'Found'));
    box.appendChild(el('div', 'week-line', `Post ideas ${w.found.idea} (added ${w.saved.idea || 0}) · Leads ${w.found.lead} (added ${w.saved.lead || 0}) · Market signals ${w.found.signal} (added ${w.saved.signal || 0})`));
    if (w.feeders.length) {
      box.appendChild(el('div', 'week-title', 'Accounts that fed your boards most'));
      box.appendChild(el('div', 'week-line', w.feeders.map(a => `@${a.handle} (${a.fits})`).join(' · ')));
    }
    if (w.neverFit.length) {
      box.appendChild(el('div', 'week-title', 'Seen 5 or more times, never fit a board'));
      box.appendChild(el('div', 'week-line', w.neverFit.map(a => `@${a.handle} (${a.seen})`).join(' · ')));
    }
  });
}

chrome.runtime.sendMessage({ type: 'FEEDCHECK_WATCH_GET' }, (r) => {
  watch = r && r.data;
  if (!watch) return;
  drawWatchList();
  boardSearch(document.getElementById('watchSearch'), document.getElementById('watchResults'), (b) => {
    if (!watch.boards.some(x => x.id === b.id)) watch.boards.push(b);
    saveWatch();
    drawWatchList();
  }, 'Watch');
  const about = document.getElementById('about');
  about.value = watch.about;
  about.addEventListener('input', () => { watch.about = about.value; saveWatch(); });
  drawKinds();
});
document.getElementById('weekBox').addEventListener('toggle', (e) => { if (e.target.open) drawWeek(); });
