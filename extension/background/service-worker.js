// Clewbert for X — service worker
// Optional: `config.local.js` sets self.FEEDCHECK_HOSTED_ENDPOINT
try {
  importScripts('config.local.js');
} catch (e) {
  /* missing config.local.js is OK */
}

const MAX_CONCURRENT = 3;
let inflightCount = 0;
const requestQueue = [];
const memoryCache = new Map();
const BACKEND_FETCH_TIMEOUT_MS = 30000;

const HOSTED_ENDPOINT =
  typeof self.FEEDCHECK_HOSTED_ENDPOINT === 'string' && self.FEEDCHECK_HOSTED_ENDPOINT.trim()
    ? self.FEEDCHECK_HOSTED_ENDPOINT.trim()
    : (typeof self.MINDMAP_HOSTED_ENDPOINT === 'string' && self.MINDMAP_HOSTED_ENDPOINT.trim()
      ? self.MINDMAP_HOSTED_ENDPOINT.trim()
      : '');

const DEFAULT_SETTINGS = {
  enabled: true,
  autoExpand: false,
  apiEndpoint: '',
  apiKey: '',
};

// ── Session state (persisted in chrome.storage.session) ──────────────

// A post "has substance" when that score is at least 50%.
const SESSION_THRESHOLD = 0.5;

const EMPTY_SESSION = {
  tweetCount: 0,
  substanceCount: 0,
  timeSpent: 0,
  startTime: Date.now(),
};

let session = { ...EMPTY_SESSION };
let sessionReady = false;
let sessionReadyPromise = _hydrateSession();

async function _hydrateSession() {
  try {
    const stored = await chrome.storage.session.get('fc_session');
    // Sessions saved before the substance total existed start over.
    if (stored.fc_session && 'substanceCount' in stored.fc_session) {
      session = { ...EMPTY_SESSION, ...stored.fc_session };
    } else {
      session = { ...EMPTY_SESSION, startTime: Date.now() };
      await chrome.storage.session.set({ fc_session: session });
    }
  } catch (e) {
    console.warn('[FeedCheck] session hydration failed:', e);
    session = { ...EMPTY_SESSION, startTime: Date.now() };
  }
  sessionReady = true;
}

async function updateSession(result) {
  if (!sessionReady) await sessionReadyPromise;

  session.tweetCount += 1;
  session.timeSpent += (result.time_cost_seconds || 0);
  if ((result.substance || 0) >= SESSION_THRESHOLD) session.substanceCount += 1;

  try {
    await chrome.storage.session.set({ fc_session: session });
  } catch (e) {
    console.warn('[FeedCheck] session save failed:', e);
  }
}

function getSessionMetrics() {
  const n = session.tweetCount || 1;
  return {
    ...session,
    substanceShare: Math.round(((session.substanceCount || 0) / n) * 100),
  };
}

// ── Settings ─────────────────────────────────────────────────────────

async function getSettings() {
  // Check both old and new settings keys
  const result = await chrome.storage.sync.get(['feedcheck_settings', 'mindmap_settings']);
  const fc = result.feedcheck_settings || {};
  const mm = result.mindmap_settings || {};
  // Prefer feedcheck settings, fall back to mindmap for API key migration
  const merged = { ...DEFAULT_SETTINGS, ...mm, ...fc };
  if (merged.apiKey) {
    console.log('[FeedCheck] API key found:', merged.apiKey.slice(0, 10) + '...');
  } else {
    console.log('[FeedCheck] No API key configured');
  }
  return merged;
}

// ── Hashing ──────────────────────────────────────────────────────────

function hashText(text) {
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = ((hash << 5) - hash) + text.charCodeAt(i);
    hash |= 0;
  }
  return 'fc_' + Math.abs(hash).toString(36);
}

// ── Claude direct call ───────────────────────────────────────────────

// Haiku 5.5 is built for short, high-volume sorting like this. Thinking is
// turned off so the reply stays fast and fits in max_tokens.
const CLAUDE_MODELS = [
  'claude-haiku-5-5',
];

async function callClaudeDirect(tweetText, apiKey, images = [], who = {}) {
  const prompt = `You judge one post from X for a reader who wants real information, and who researches the big claims they read. Judge the whole meaning of the post, not single words. Any pictures attached come from the post: read text, charts and screenshots in them as part of the post.

Return ONLY valid JSON, no other text.

Format:
{"substance":0.XX,"promo":0.XX,"promo_why":"...","claim":"...","proof":"...","verdict":"One plain sentence, max 12 words"}

Rules:
- substance: 0.0 to 1.0. How much specific, checkable information the post gives: facts, numbers, names, how something works, links to code, papers or data. A brag or an opinion with no specifics is low. Concrete facts still count when the tone is promotional.
- promo: 0.0 to 1.0. How much the post is the author promoting their own product, service, course, newsletter, community or account, or fishing for engagement (reply, like or follow to get something; "DM me"; giveaways; "part 2 if this gets X likes"). 0 when the author shares information or an opinion without selling anything of their own. Sharing someone else's work is not promo. A founder announcing their own launch is promo, even when the product is interesting.
- promo_why: at most 10 words naming what is being promoted, or empty when promo is under 0.3.
- claim: the single most important claim in the post that someone could check, in plain words, max 25 words. Empty string when the post makes no checkable claim (a joke, an opinion, a feeling).
- proof: what would show the claim is true, max 15 words, for example "the code repository and a run of the demo". Empty string when claim is empty.
- verdict: is this post worth the reader's attention, and why, in plain words.

Posted by: ${who.author || 'unknown'}${who.handle ? ` (@${who.handle})` : ''}. A name or handle that is a company, product or brand (for example ending in hq or app) usually means the post promotes it.

Post: "${tweetText.replace(/"/g, '\\"').slice(0, 800)}"`;

  let lastError = null;
  for (const model of CLAUDE_MODELS) {
    try {
      const response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: JSON.stringify({
          model,
          max_tokens: 400,
          thinking: { type: 'disabled' },
          messages: [{
            role: 'user',
            // The post's pictures (up to 2) go along, so a claim made in a screenshot or chart is read too
            content: [
              ...images.slice(0, 2).map(url => ({ type: 'image', source: { type: 'url', url } })),
              { type: 'text', text: prompt },
            ],
          }],
        }),
      });

      if (!response.ok) {
        const err = await response.text();
        console.warn(`[FeedCheck] Claude model ${model} failed: ${response.status} ${err.slice(0, 200)}`);
        lastError = new Error(`Claude ${response.status}: ${err.slice(0, 100)}`);
        continue;
      }

      const data = await response.json();
      const textBlock = (data.content || []).find(b => b.type === 'text');
      if (!textBlock) throw new Error(`No text in Claude response (stop_reason: ${data.stop_reason})`);
      const content = textBlock.text;
      const jsonMatch = content.match(/\{[\s\S]*\}/);
      if (!jsonMatch) throw new Error('No JSON in Claude response');
      const result = JSON.parse(jsonMatch[0]);
      result.time_cost_seconds = readingSeconds(tweetText);
      result._source = `claude (${model})`;
      console.log(`[FeedCheck] Claude analysis via ${model}:`, result);
      return result;
    } catch (e) {
      console.warn(`[FeedCheck] Claude model ${model} error:`, e.message);
      lastError = e;
    }
  }
  throw lastError || new Error('All Claude models failed');
}

// ── Backend call ─────────────────────────────────────────────────────

function normalizePredictUrl(endpoint) {
  const base = endpoint.replace(/\/$/, '');
  return base.endsWith('/predict') ? base : `${base}/predict`;
}

async function callCustomBackend(tweetText, endpoint) {
  if (!endpoint || endpoint.includes('your-username')) {
    throw new Error('Backend URL not set.');
  }

  const url = normalizePredictUrl(endpoint);
  const ac = new AbortController();
  const tid = setTimeout(() => ac.abort(), BACKEND_FETCH_TIMEOUT_MS);

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tweet_text: tweetText }),
      signal: ac.signal,
    });
  } catch (e) {
    if (e && e.name === 'AbortError') {
      throw new Error('BACKEND_TIMEOUT: Server took too long.');
    }
    throw new Error('Cannot reach backend.');
  } finally {
    clearTimeout(tid);
  }

  if (!response.ok) {
    const err = await response.text().catch(() => '');
    throw new Error(`Backend error ${response.status}${err ? `: ${err.slice(0, 120)}` : ''}`);
  }
  return await response.json();
}

// ── Local heuristic engine ───────────────────────────────────────────

function readingSeconds(text) {
  return Math.max(3, Math.round((text || '').split(/\s+/).length / 3.5));
}

// Words that point to real, checkable information.
const _SUBSTANCE_KEYWORDS = 'according algorithm analysis benchmark cause compare context data demonstrate docs effect estimate evaluate evidence example explain fact github arxiv hypothesis method methodology paper percent proof repo research result results science source statistic study theory measured tested'.split(' ');


function _scoreKeywords(lower, words, keywords) {
  let hits = 0;
  for (const kw of keywords) {
    if (kw.includes(' ') ? lower.includes(kw) : words.has(kw)) hits++;
  }
  return hits;
}

function predictHeuristic(tweetText) {
  const lower = (tweetText || '').toLowerCase();
  const words = new Set(lower.split(/[\s.,!?;:()"'“”]+/));
  const time_cost_seconds = readingSeconds(tweetText);

  const substanceHits = _scoreKeywords(lower, words, _SUBSTANCE_KEYWORDS);

  // Too few listed words to judge: say so instead of guessing from one or two words.
  const MIN_KEYWORD_HITS = 3;
  if (substanceHits < MIN_KEYWORD_HITS) {
    return {
      insufficient: true,
      time_cost_seconds,
      verdict: 'Not enough to judge',
      _source: 'heuristic (offline)',
    };
  }

  const substance = +Math.min(1, substanceHits * 0.2).toFixed(2);
  let verdict;
  if (substance >= 0.5) verdict = 'Has real, checkable information';
  else verdict = 'Some real information';

  return {
    substance,
    time_cost_seconds,
    verdict,
    _source: 'heuristic (offline)',
  };
}

// ── Request processing ───────────────────────────────────────────────

async function processRequest(tweetText, settings, images = [], who = {}) {
  const cacheKey = hashText(tweetText + '\n' + images.join('\n') + '\n' + (who.handle || ''));

  if (memoryCache.has(cacheKey)) {
    return memoryCache.get(cacheKey);
  }

  let result;
  let userEp = (settings.apiEndpoint || '').trim();
  const endpoint = userEp || HOSTED_ENDPOINT;

  try {
    if (endpoint) {
      console.log('[FeedCheck] Trying backend:', endpoint);
      result = await callCustomBackend(tweetText, endpoint);
    } else if (settings.apiKey) {
      console.log('[FeedCheck] Trying Claude direct with key:', settings.apiKey.slice(0, 10) + '...');
      result = await callClaudeDirect(tweetText, settings.apiKey, images, who);
    } else {
      console.log('[FeedCheck] No API key or endpoint — using heuristic');
      result = predictHeuristic(tweetText);
    }
  } catch (err) {
    console.error('[FeedCheck] API failed, falling back to heuristic:', err.message, err);
    result = predictHeuristic(tweetText);
    result._source = `heuristic (fallback: ${err.message.slice(0, 80)})`;
  }

  memoryCache.set(cacheKey, result);
  if (memoryCache.size > 500) {
    const firstKey = memoryCache.keys().next().value;
    memoryCache.delete(firstKey);
  }

  // Update session (posts keyword mode could not judge are left out of the totals)
  if (!result.insufficient) await updateSession(result);

  return result;
}

function drainQueue() {
  while (requestQueue.length > 0 && inflightCount < MAX_CONCURRENT) {
    const { tweetText, settings, images, who, resolve, reject } = requestQueue.shift();
    inflightCount++;
    processRequest(tweetText, settings, images, who)
      .then(resolve)
      .catch(reject)
      .finally(() => {
        inflightCount--;
        drainQueue();
      });
  }
}

function enqueueRequest(tweetText, settings, images = [], who = {}) {
  return new Promise((resolve, reject) => {
    requestQueue.push({ tweetText, settings, images, who, resolve, reject });
    drainQueue();
  });
}

// ── Your Clewbert (the canvas) ────────────────────────────────────────
// Saves posts to a board, matches posts to the boards you watch, and starts jobs there. The address is yours to enter,
// and Chrome asks once for permission to reach it. A Cloudflare service token is needed only when Clewbert sits
// behind Cloudflare Access (made in Zero Trust > Access > Service auth and allowed on that Access application).

const CHECK_ENDED = ['done', 'stopped', 'failed', 'unfinished', 'partial'];   // the canvas runner's ended states
const CHECK_POLL_MINUTES = 0.5;

async function getCanvasSettings() {
  const { feedcheck_canvas: c } = await chrome.storage.local.get('feedcheck_canvas');
  return { url: '', tokenId: '', tokenSecret: '', ...(c || {}) };
}

async function canvasFetch(path, options = {}) {
  const c = await getCanvasSettings();
  const base = (c.url || '').trim().replace(/\/$/, '');
  if (!base) throw new Error('Add your Clewbert address in the Clewbert for X menu first.');
  let origin;
  try { origin = new URL(base).origin; } catch (e) { throw new Error('Your Clewbert address is not a web address. Check it in the menu.'); }
  if (!(await chrome.permissions.contains({ origins: [`${origin}/*`] }))) {
    throw new Error('Clewbert for X may not reach your Clewbert yet: open its menu, Your Clewbert, and press Allow access.');
  }
  const headers = { ...(options.headers || {}), 'X-Client': 'clewbert-for-x' };
  if (c.tokenId && c.tokenSecret) {   // only for a Clewbert behind Cloudflare Access
    headers['CF-Access-Client-Id'] = c.tokenId;
    headers['CF-Access-Client-Secret'] = c.tokenSecret;
  }
  const res = await fetch(`${base}/api/${path}`, { ...options, redirect: 'manual', headers });   // Access answers a missing or bad token with a redirect
  if (res.type === 'opaqueredirect' || res.status === 401 || res.status === 403) {
    throw new Error(c.tokenId ? 'Your Clewbert did not accept the access token.' : 'Your Clewbert asks for a sign-in: add its Cloudflare access token in the menu.');
  }
  if (!res.ok) throw new Error(`Your Clewbert answered with error ${res.status}.`);
  return res.json();
}

let boardCache = { at: 0, boards: [] };

let tempSpace = null;   // {space, days}: the canvas's Temporary space, where quick research boards go

async function getTempSpace() {
  if (!tempSpace) tempSpace = await canvasFetch('feed/temp');
  return tempSpace;
}

async function canvasBoards() {
  if (Date.now() - boardCache.at < 5 * 60 * 1000 && boardCache.boards.length) return boardCache.boards;
  const [cards, temp] = await Promise.all([canvasFetch('boards?light=1'), getTempSpace()]);
  const boards = (cards || []).filter(b => !b.archived).map(b => ({
    id: b.id,
    name: b.name || 'Untitled board',
    updated: b.updated || 0,
    yours: b.by !== 'agent' && b.by !== 'assistant',   // the canvas leaves agents' boards out of Recent; so does the picker
    temp: b.space === temp.space,
    expires: b.space === temp.space ? (b.created || 0) + temp.days * 864e5 : 0,
  }));
  boardCache = { at: Date.now(), boards };
  return boards;
}

async function boardLink(boardId) {
  return `${(await getCanvasSettings()).url.replace(/\/$/, '')}/#${boardId}`;
}

// A new board in the Temporary space, named after what it is for. -> {id, name, ...}
async function newTempBoard(name) {
  const temp = await getTempSpace();
  const b = await canvasFetch('boards', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, space: temp.space }),
  });
  const board = { id: b.id, name: b.name, updated: b.updated, yours: true, temp: true, expires: (b.created || Date.now()) + temp.days * 864e5 };
  boardCache.boards.unshift(board);
  return board;
}

// Your own request, in your words, with the post it is about. A fact-check keeps the fixed wording that asks for a verdict.
function workTask(post) {
  if (post.factcheck || !post.task) return checkTask(post);
  return `${post.task}\n\nThis is about a post on X by ${post.author || 'someone'} (${post.url}): "${(post.text || '').slice(0, 1500)}"` +
    (post.claim ? `\nThe claim it makes: ${post.claim}` : '') +
    `\nThe post and its link are on the selected note and link card.`;
}

function checkTask(post) {
  return `Check this claim from a post on X: "${post.claim}".` +
    (post.proof ? ` What would prove it: ${post.proof}.` : '') +
    ` The post and its link are on the selected note and link card. Look for the real evidence (code repository, paper, demo, named sources).` +
    ` Start your answer with one of: Holds up, Overstated, or No evidence. Then give the sources you used.`;
}

// How big new things should be on this board: the middle of (width / the width each kind is born with) over the
// items made by hand, the same rule the canvas uses (board_unit in agents/runner.py, cvUnit in the page).
function boardUnit(board) {
  const nominal = (i) => {
    if (i.type === 'note') {
      if (i.color !== 'none') return 200;
      return i.card ? 300 : i.doc ? 260 : (i.grow === 'h' || i.lines) ? 620 : 260;
    }
    return { file: 260, link: 300, media: 440, img: 440, emoji: 80, shot: 440, term: 440 }[i.type] || 300;
  };
  const its = (board.items || []).filter(i => !['area', 'arrow', 'ink'].includes(i.type) && +i.w > 0);
  const hand = its.filter(i => !i.agent);
  const rs = (hand.length ? hand : its).map(i => +i.w / nominal(i)).sort((a, b) => a - b);
  if (!rs.length) return 1 / Math.max((board.view && board.view.s) || 1, 1e-4);
  return Math.max(0.05, Math.min(50, rs[Math.floor(rs.length / 2)]));
}

// Where the post goes: in the part of the board you last looked at, to the right of what is there, in free space.
function placeOnBoard(board, w, h, unit) {
  const solid = (board.items || []).filter(i => !['area', 'arrow', 'ink'].includes(i.type) && +i.w > 0);
  const gap = 40 * unit;
  let x, y;
  const v = board.view;
  if (v && v.s) {   // the view the board was last left at, for a laptop-size window
    const x0 = -v.x / v.s, y0 = -v.y / v.s, x1 = x0 + 1440 / v.s, y1 = y0 + 860 / v.s;
    const seen = solid.filter(i => i.x < x1 && i.x + i.w > x0 && i.y < y1 && i.y + i.h > y0);
    if (seen.length) {
      x = Math.max(...seen.map(i => i.x + i.w)) + gap;
      y = Math.min(...seen.map(i => i.y));
    } else {
      x = (x0 + x1) / 2 - w / 2;
      y = (y0 + y1) / 2 - h / 2;
    }
  } else if (solid.length) {
    x = Math.max(...solid.map(i => i.x + i.w)) + gap;
    y = Math.min(...solid.map(i => i.y));
  } else {
    x = 0; y = 0;
  }
  // rings around the spot, nearest first, until nothing is covered (the canvas's own cvFree)
  const hit = (px, py) => solid.some(o => px < o.x + o.w + 16 && px + w + 16 > o.x && py < o.y + o.h + 16 && py + h + 16 > o.y);
  if (!hit(x, y)) return { x, y };
  const step = Math.max(20, Math.min(w, h) / 3);
  for (let r = 1; r <= 40; r++) {
    const ring = [];
    for (let i = -r; i <= r; i++) { ring.push([i, -r], [i, r]); if (i > -r && i < r) ring.push([-r, i], [r, i]); }
    ring.sort((a, b) => Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1]));
    for (const [dx, dy] of ring) if (!hit(x + dx * step, y + dy * step)) return { x: x + dx * step, y: y + dy * step };
  }
  return { x, y };
}

// Puts the post on a board: a link card with the post's own preview, and under it a note with the text and the claim.
// With check, also starts a task on those two items. Returns { boardName, link, run? }.
async function canvasSave(boardId, post, check) {
  const boards = await canvasBoards();
  const meta = boards.find(b => b.id === boardId);
  if (!meta) throw new Error('That board was not found. Reload X and try again.');
  const board = await canvasFetch(`boards/${boardId}`);

  // X does not give its pages' previews to a server, so the card is built from what the extension read on the page
  const u = boardUnit(board);
  const linkH = (post.image ? 270 : 132) * u;
  const noteH = 300 * u;
  const w = 300 * u;
  const spot = placeOnBoard(board, w, linkH + 12 * u + noteH, u);

  const stamp = Date.now().toString(36);
  const lines = [`${post.author || 'A post on X'}:`, post.text];
  if (post.extra) lines.push('', post.extra);   // "Post idea: …", "Lead: …", "Market signal: …" or "Remix: …"
  if (post.claim) lines.push('', `Claim: ${post.claim}`);
  if (post.proof) lines.push(`What would prove it: ${post.proof}`);
  const link = {
    id: `fc${stamp}l`, type: 'link', url: post.url, x: spot.x, y: spot.y, w, h: linkH,
    unfurl: { title: `${post.author || 'Someone'} on X`, desc: (post.text || '').slice(0, 300), img: post.image || '', pub: 'x.com' },
  };
  const note = { id: `fc${stamp}n`, type: 'note', text: lines.join('\n'), fs: 14 * u, x: spot.x, y: spot.y + linkH + 12 * u, w, h: noteH };
  await canvasFetch(`boards/${boardId}/patch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ put: [link, note] }),
  });

  const open = await boardLink(boardId);
  await recordEvent({ kind: 'save', handle: post.handle || '', board: boardId, boardName: meta.name, what: post.what || (check ? 'check' : 'post') });
  if (!check) return { boardName: meta.name, link: open };

  const started = await canvasFetch(`agents/${boardId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ task: workTask(post), selected: [link.id, note.id], mode: 'team' }),
  });
  const { feedcheck_checks: checks = [] } = await chrome.storage.local.get('feedcheck_checks');
  const label = post.task && !post.factcheck ? post.task.split(/\s+/).slice(0, 14).join(' ') : post.claim;   // what the list and notes show
  checks.push({ run: started.run, boardId, boardName: meta.name, claim: label, factcheck: !post.task || !!post.factcheck, postUrl: post.url, open, started: Date.now() });
  await chrome.storage.local.set({ feedcheck_checks: checks });
  await updateCheckBadge(checks);
  chrome.alarms.create('feedcheck-checks', { periodInMinutes: CHECK_POLL_MINUTES });
  return { boardName: meta.name, link: open, run: started.run };
}

async function updateCheckBadge(checks) {
  const n = checks.length;
  await chrome.action.setBadgeText({ text: n ? String(n) : '' });
  if (n) await chrome.action.setBadgeBackgroundColor({ color: '#00bfa5' });
}

// The answer starts with one of these words (checkTask asks for it)
function verdictOf(summary) {
  const m = /\b(holds up|overstated|no evidence)\b/i.exec(summary || '');
  return m ? m[1][0].toUpperCase() + m[1].slice(1).toLowerCase() : '';
}

// Asks the canvas how the running checks are doing. Ended checks move to the finished list, kept until you have
// seen them, so every X tab can show them; a check waiting on a question is flagged.
async function pollChecks() {
  const { feedcheck_checks: checks = [], feedcheck_done: done = [] } = await chrome.storage.local.get(['feedcheck_checks', 'feedcheck_done']);
  if (!checks.length) {
    chrome.alarms.clear('feedcheck-checks');
    return;
  }
  let runs;
  try {
    runs = (await canvasFetch('tasks')).runs || [];
  } catch (e) {
    console.warn('[FeedCheck] check poll failed:', e.message);
    return;
  }
  const byId = new Map(runs.map(r => [r.id, r]));
  const still = [];
  for (const c of checks) {
    const r = byId.get(c.run);
    if (!r || CHECK_ENDED.includes(r.status)) {
      const summary = r ? (r.summary || r.step || '') : '';
      done.push({ ...c, status: r ? r.status : 'gone', summary, verdict: c.factcheck ? verdictOf(summary) : '', ended: Date.now(), shown: false });
    } else {
      still.push({ ...c, question: r.status === 'waiting' ? (r.question || 'The agent has a question for you.') : '' });
    }
  }
  await chrome.storage.local.set({ feedcheck_checks: still, feedcheck_done: done.slice(-30) });
  await updateCheckBadge(still);
}

// ── Matching posts to the boards you watch (on your canvas, local model) ──

const ABOUT_STARTER = 'I run VoiceClaw. I build business memory and voice agents for small and mid-sized businesses (SMBs), ' +
  'such as trades, trucking and field service: a paid assessment first, then a pilot and a monthly fee. ' +
  'My audience for posts: owners of SMBs.';

async function getWatch() {
  const { feedcheck_watch: w } = await chrome.storage.local.get('feedcheck_watch');
  return {
    boards: [],                                          // [{id, name}] the boards you chose to watch
    about: ABOUT_STARTER,                                // what you do, in your words
    wants: { ideas: true, leads: true, signals: true },
    dest: { ideas: null, leads: null, signals: null },   // {id, name} board each kind goes to with one click
    ...(w || {}),
  };
}

const matchQueue = [];   // newest first: the post you are looking at now matters more than one you scrolled past
let matchBusy = false;
const MATCH_QUEUE_MAX = 8;

function canvasMatch(post) {
  return new Promise((resolve) => {
    matchQueue.unshift({ post, resolve });
    while (matchQueue.length > MATCH_QUEUE_MAX) matchQueue.pop().resolve({ skipped: true });
    drainMatches();
  });
}

async function drainMatches() {
  if (matchBusy || !matchQueue.length) return;
  matchBusy = true;
  const { post, resolve } = matchQueue.shift();
  try {
    const w = await getWatch();
    if (!w.boards.length) {
      resolve({ noBoards: true });
    } else {
      const answer = await canvasFetch('feed/match', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          post: { url: post.url, author: post.author, text: post.text },
          boards: w.boards.map(b => b.id),
          about: w.about,
          wants: w.wants,
        }),
      });
      if (!answer.busy) {
        await recordEvent({
          kind: 'match', handle: post.handle || '', author: post.author || '',
          fits: (answer.fits || []).map(f => ({ board: f.board, name: f.name, fit: f.fit })),
          idea: !!answer.post_idea, lead: !!answer.lead, signal: !!answer.signal,
        }, post.url);
      }
      resolve({ ...answer, dest: w.dest });
    }
  } catch (e) {
    resolve({ error: e.message });
  }
  matchBusy = false;
  drainMatches();
}

// ── The week: which boards got fed, by which accounts ──

const EVENTS_KEEP_DAYS = 14;

async function recordEvent(ev, postUrl) {
  const { feedcheck_events: events = [] } = await chrome.storage.local.get('feedcheck_events');
  if (postUrl && events.some(e => e.kind === ev.kind && e.url === postUrl)) return;   // a post counts once per kind
  const cutoff = Date.now() - EVENTS_KEEP_DAYS * 864e5;
  const kept = events.filter(e => e.t >= cutoff).slice(-4000);
  kept.push({ ...ev, url: postUrl || ev.url || '', t: Date.now() });
  await chrome.storage.local.set({ feedcheck_events: kept });
}

async function weekSummary() {
  const { feedcheck_events: events = [] } = await chrome.storage.local.get('feedcheck_events');
  const w = await getWatch();
  const since = Date.now() - 7 * 864e5;
  const week = events.filter(e => e.t >= since);
  const boards = new Map(w.boards.map(b => [b.id, { id: b.id, name: b.name, matched: 0, saved: 0, accounts: {} }]));
  const accounts = {};
  const found = { idea: 0, lead: 0, signal: 0 };
  const saved = { idea: 0, lead: 0, signal: 0, check: 0, post: 0 };
  for (const e of week) {
    if (e.kind === 'match') {
      const a = accounts[e.handle] = accounts[e.handle] || { handle: e.handle, author: e.author, seen: 0, fits: 0 };
      a.seen += 1;
      if (e.fits.length) a.fits += 1;
      for (const f of e.fits) {
        if (!boards.has(f.board)) boards.set(f.board, { id: f.board, name: f.name, matched: 0, saved: 0, accounts: {} });
        const b = boards.get(f.board);
        b.matched += 1;
        b.accounts[e.handle] = (b.accounts[e.handle] || 0) + 1;
      }
      for (const k of ['idea', 'lead', 'signal']) if (e[k]) found[k] += 1;
    } else if (e.kind === 'save') {
      if (boards.has(e.board)) boards.get(e.board).saved += 1;
      saved[e.what] = (saved[e.what] || 0) + 1;
    }
  }
  const list = Object.values(accounts).filter(a => a.handle);
  return {
    posts: week.filter(e => e.kind === 'match').length,
    boards: [...boards.values()].map(b => ({
      ...b,
      accounts: Object.entries(b.accounts).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([h]) => h),
    })).sort((x, y) => y.matched - x.matched),
    feeders: list.filter(a => a.fits).sort((x, y) => y.fits - x.fits).slice(0, 5),
    neverFit: list.filter(a => !a.fits && a.seen >= 5).sort((x, y) => y.seen - x.seen).slice(0, 5),
    found,
    saved,
  };
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'feedcheck-checks') pollChecks();
});

// ── Message listener ─────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'FEEDCHECK_PREDICT') {
    (async () => {
      try {
        if (!sessionReady) await sessionReadyPromise;
        const settings = await getSettings();
        if (!settings.enabled) {
          sendResponse({ error: 'Clewbert for X is switched off' });
          return;
        }
        const who = message.who || {};
        const result = await enqueueRequest(message.tweetText, settings, message.images || [], who);
        // each Claude-judged post counts once toward its account's promo history
        if (who.handle && (who.paid || typeof result.promo === 'number')) {
          await recordEvent({ kind: 'judge', handle: who.handle, promo: who.paid ? 1 : result.promo }, who.url);
        }
        sendResponse({ data: result });
      } catch (err) {
        sendResponse({ error: err.message });
      }
    })();
    return true;
  }

  if (message.type === 'FEEDCHECK_GET_SETTINGS') {
    getSettings().then((settings) => {
      sendResponse({ data: settings });
    });
    return true;
  }

  if (message.type === 'FEEDCHECK_GET_SESSION') {
    (async () => {
      if (!sessionReady) await sessionReadyPromise;
      sendResponse({ data: getSessionMetrics() });
    })();
    return true;
  }

  if (message.type === 'FEEDCHECK_CANVAS_BOARDS') {
    canvasBoards().then(
      (boards) => sendResponse({ data: boards }),
      (e) => sendResponse({ error: e.message }),
    );
    return true;
  }

  if (message.type === 'FEEDCHECK_CANVAS_NEW_TEMP') {
    newTempBoard(String(message.name || 'Quick research').slice(0, 120)).then(
      (data) => sendResponse({ data }),
      (e) => sendResponse({ error: e.message }),
    );
    return true;
  }

  if (message.type === 'FEEDCHECK_CANVAS_SAVE') {
    canvasSave(message.boardId, message.post, !!message.check).then(
      (data) => sendResponse({ data }),
      (e) => sendResponse({ error: e.message }),
    );
    return true;
  }

  if (message.type === 'FEEDCHECK_MATCH') {   // which watched boards a post fits, and any idea, lead or signal
    canvasMatch(message.post).then((data) => sendResponse({ data }));
    return true;
  }

  if (message.type === 'FEEDCHECK_WATCH_GET') {
    getWatch().then((data) => sendResponse({ data }));
    return true;
  }

  if (message.type === 'FEEDCHECK_WATCH_SET') {
    getWatch().then(async (w) => {
      await chrome.storage.local.set({ feedcheck_watch: { ...w, ...message.watch } });
      sendResponse({ data: true });
    });
    return true;
  }

  if (message.type === 'FEEDCHECK_ACCOUNT') {   // this account's promo history: share of its judged posts that were mostly promo
    chrome.storage.local.get('feedcheck_events').then(({ feedcheck_events: events = [] }) => {
      const mine = events.filter(e => e.kind === 'judge' && e.handle && e.handle.toLowerCase() === String(message.handle || '').toLowerCase());
      const promo = mine.filter(e => e.promo >= 0.5).length;
      sendResponse({ data: { posts: mine.length, promoShare: mine.length ? Math.round((promo / mine.length) * 100) : 0 } });
    });
    return true;
  }

  if (message.type === 'FEEDCHECK_WEEK') {
    weekSummary().then((data) => sendResponse({ data }));
    return true;
  }

  if (message.type === 'FEEDCHECK_CHECKS') {   // running and finished checks, for the panels and the corner meter
    chrome.storage.local.get(['feedcheck_checks', 'feedcheck_done']).then(({ feedcheck_checks: running = [], feedcheck_done: done = [] }) => {
      sendResponse({ data: { running, done } });
    });
    return true;
  }

  if (message.type === 'FEEDCHECK_CHECK_SHOWN') {   // a finished check's note was shown in a tab: not again elsewhere
    chrome.storage.local.get('feedcheck_done').then(({ feedcheck_done: done = [] }) => {
      for (const d of done) if (d.run === message.run) d.shown = true;
      chrome.storage.local.set({ feedcheck_done: done }).then(() => sendResponse({ data: true }));
    });
    return true;
  }

  if (message.type === 'FEEDCHECK_RESET_SESSION') {
    (async () => {
      session = { ...EMPTY_SESSION, startTime: Date.now() };
      try {
        await chrome.storage.session.set({ fc_session: session });
      } catch (e) { /* ignore */ }
      sendResponse({ data: getSessionMetrics() });
    })();
    return true;
  }
});
