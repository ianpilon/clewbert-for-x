// FeedCheck — service worker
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

const VIEWPOINT_BUCKETS = [
  'tech optimism', 'tech skepticism', 'political left', 'political right',
  'finance/crypto', 'health mainstream', 'health alternative',
  'culture progressive', 'culture traditional', 'science/academic',
  'sports/entertainment', 'personal/lifestyle',
];

// ── Session state (persisted in chrome.storage.session) ──────────────

const EMPTY_SESSION = {
  tweetCount: 0,
  totalStress: 0,
  timeSpent: 0,
  timeWellSpent: 0,
  viewpointsSeen: [],
  startTime: Date.now(),
};

let session = { ...EMPTY_SESSION };
let sessionReady = false;
let sessionReadyPromise = _hydrateSession();

async function _hydrateSession() {
  try {
    const stored = await chrome.storage.session.get('fc_session');
    if (stored.fc_session) {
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
  session.totalStress += (result.stress || 0);
  session.timeSpent += (result.time_cost_seconds || 0);

  const v = result.value || {};
  const goodValue = Math.max(v.learning || 0, v.entertainment || 0, v.connection || 0);
  if (goodValue > (v.waste || 0)) {
    session.timeWellSpent += (result.time_cost_seconds || 0);
  }

  const vps = result.viewpoints || [];
  for (const vp of vps) {
    if (!session.viewpointsSeen.includes(vp)) {
      session.viewpointsSeen.push(vp);
    }
  }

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
    doomScrollScore: Math.round((session.totalStress / n) * 100),
    timeValueRatio: session.timeSpent > 0 ? +(session.timeWellSpent / session.timeSpent).toFixed(2) : 1,
    echoChamberScore: +(session.viewpointsSeen.length / VIEWPOINT_BUCKETS.length).toFixed(2),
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

async function callClaudeDirect(tweetText, apiKey) {
  const prompt = `You are a social media wellness analysis engine. Analyze this tweet's FULL MEANING AND CONTEXT — not just individual keywords. Consider the overall intent, tone, subject matter, and emotional impact on the reader.

Return ONLY valid JSON, no other text.

Format:
{"value":{"learning":0.XX,"entertainment":0.XX,"connection":0.XX,"waste":0.XX},"stress":0.XX,"viewpoints":["bucket1"],"time_cost_seconds":N,"verdict":"One sentence, max 15 words"}

Rules:
- Analyze the COMPLETE CONTEXT of the tweet. "I love you" said before a boxing knockout is sports entertainment, NOT genuine human connection. Violence described in news is stressful content, not connection.
- value: four floats 0.0-1.0. What does this tweet ACTUALLY deliver to the reader?
  - learning: genuine new information, insight, education
  - entertainment: humor, sports, art, amusement (boxing highlights = entertainment)
  - connection: authentic human empathy, support, community
  - waste: engagement bait, empty provocation, rage farming, hollow takes
- stress: 0.0 (calm) to 1.0 (fight-or-flight). Content about violence, crime, conflict, fear should score HIGH even if the framing is positive.
- viewpoints: 1-3 from: tech optimism, tech skepticism, political left, political right, finance/crypto, health mainstream, health alternative, culture progressive, culture traditional, science/academic, sports/entertainment, personal/lifestyle
- time_cost_seconds: estimated seconds to read (word count / 3.5, minimum 3)
- verdict: honest one-liner about the tweet's real value-for-time to the reader

Tweet: "${tweetText.replace(/"/g, '\\"').slice(0, 800)}"`;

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
          messages: [{ role: 'user', content: prompt }],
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

const _STRESS_KEYWORDS = {
  outrage: 'absurd angry awful corrupt criminal cruel despicable disgusting embarrassing evil exploit fraud furious greed horrible hypocrisy idiot illegal immoral incompetent injustice insane liar lie manipulate outrage pathetic predator propaganda racist rage scandal scam shame sick steal stupid terrible trash unfair unforgivable vile wrong'.split(' '),
  fear: 'afraid alarming anxiety attack banned bomb catastrophe collapse crash crisis danger dead death destroy disaster doom emergency enemy explode fatal fear fight fire flood gun harm horror hurt kill knife murder panic perp poison risk scared shock stab suffer terror threat toxic trauma victim violence violent virus war warning weapon worry'.split(' '),
  pressure: 'grind hustle obsess discipline sigma 10x grindset weak lazy pathetic soft loser behind failing wasting missed'.split(' '),
};

const _VALUE_KEYWORDS = {
  learning: 'according algorithm analysis cause compare context correlate data demonstrate effect estimate evaluate evidence example explain fact figure hypothesis implication logic moreover nuance observe percent proof prove reason research result science significant source statistic study theory therefore variable insight paper methodology framework concept principle fundamental'.split(' '),
  entertainment: 'lol lmao haha funny hilarious joke comedy meme parody satire wholesome cute adorable amazing beautiful art music movie show game play watch listen enjoy fun laugh smile creative brilliant legendary iconic'.split(' '),
  connection: 'agree relate same feel together community support help share friend family love care empathy understand grateful thankful appreciate kind hug proud celebrate congrats welcome miss remember tribute honor inspire encourage solidarity'.split(' '),
  waste: 'ratio cope seethe clown mid based cringe cancel cancelled stan fam slay ong bait ragebait engagement impressions thread giveaway retweet'.split(' '),
};

const _VP_KEYWORDS = {
  'tech optimism': 'ai innovation startup disrupt scale automate future progress breakthrough agi exponential bullish'.split(' '),
  'tech skepticism': 'surveillance privacy monopoly dystopia alignment regulation antitrust bias deepfake'.split(' '),
  'political left': 'equity inequality workers union progressive marginalized redistribute billionaire'.split(' '),
  'political right': 'freedom liberty deregulate patriot traditional border constitution meritocracy'.split(' '),
  'finance/crypto': 'bitcoin crypto ethereum defi nft blockchain stock invest market portfolio dividend yield inflation'.split(' '),
  'health mainstream': 'vaccine cdc fda clinical peer-reviewed doctor physician prescription therapy diagnosis treatment medical'.split(' '),
  'health alternative': 'natural holistic detox cleanse supplement organic homeopathic biohack'.split(' '),
  'culture progressive': 'representation inclusion diverse lgbtq pronouns intersectional ally privilege awareness empowerment'.split(' '),
  'culture traditional': 'tradition heritage faith church marriage parenting conservative morals virtue'.split(' '),
  'science/academic': 'study research paper peer journal hypothesis experiment methodology findings conclusion professor university phd'.split(' '),
  'sports/entertainment': 'game score championship playoff season player coach mvp draft trade concert album tour streaming netflix premiere'.split(' '),
  'personal/lifestyle': 'routine workout recipe travel outfit aesthetic vlog productivity habits goals'.split(' '),
};

function _seededRandom(text) {
  let h = 0;
  for (let i = 0; i < text.length; i++) {
    h = ((h << 5) - h + text.charCodeAt(i)) | 0;
  }
  h = Math.abs(h);
  return () => {
    h = (h * 16807 + 0) % 2147483647;
    return (h - 1) / 2147483646;
  };
}

function _scoreKeywords(lower, words, keywords) {
  let hits = 0;
  for (const kw of keywords) {
    if (kw.includes(' ') ? lower.includes(kw) : words.has(kw)) hits++;
  }
  return hits;
}

function predictHeuristic(tweetText) {
  const lower = (tweetText || 'empty').toLowerCase();
  const words = new Set(lower.split(/\s+/));
  const rng = _seededRandom(lower);
  const pick = (min, max) => +(min + rng() * (max - min)).toFixed(2);

  // Stress — each hit contributes significantly (1 hit ≈ 0.2, 3 hits ≈ 0.55, 5+ ≈ 0.8+)
  let stressHits = 0;
  for (const kws of Object.values(_STRESS_KEYWORDS)) {
    stressHits += _scoreKeywords(lower, words, kws);
  }
  const rawStress = Math.min(1, stressHits * 0.18);
  let stress = +(0.03 + rawStress * 0.95 + pick(-0.03, 0.03)).toFixed(2);
  stress = Math.max(0, Math.min(1, stress));

  // Value — stress bleeds into waste and suppresses positive categories
  const vScores = {};
  for (const [cat, kws] of Object.entries(_VALUE_KEYWORDS)) {
    vScores[cat] = _scoreKeywords(lower, words, kws);
  }
  // Stress keywords also count as waste hits
  vScores.waste = (vScores.waste || 0) + stressHits;

  const totalHits = Object.values(vScores).reduce((a, b) => a + b, 0) || 1;
  const value = {};
  for (const cat of ['learning', 'entertainment', 'connection', 'waste']) {
    let raw = vScores[cat] / totalHits;
    // High stress suppresses positive categories
    if (cat !== 'waste' && stress > 0.3) {
      raw *= Math.max(0.1, 1 - stress);
    }
    value[cat] = +Math.max(0, Math.min(1, raw + pick(-0.03, 0.03))).toFixed(2);
  }
  if (Object.values(vScores).reduce((a, b) => a + b, 0) === 0) {
    value.learning = pick(0.05, 0.15);
    value.entertainment = pick(0.10, 0.25);
    value.connection = pick(0.05, 0.15);
    value.waste = pick(0.35, 0.55);
  }

  // Viewpoints
  const vpScores = [];
  for (const [bucket, kws] of Object.entries(_VP_KEYWORDS)) {
    const hits = _scoreKeywords(lower, words, kws);
    if (hits > 0) vpScores.push([bucket, hits]);
  }
  vpScores.sort((a, b) => b[1] - a[1]);
  let viewpoints = vpScores.slice(0, 3).map(v => v[0]);
  if (viewpoints.length === 0) {
    viewpoints = [['personal/lifestyle', 'sports/entertainment'][Math.floor(rng() * 2)]];
  }

  // Time cost
  const wordCount = tweetText.split(/\s+/).length;
  const time_cost_seconds = Math.max(3, Math.round(wordCount / 3.5));

  // Verdict — stress overrides positive verdicts at moderate levels
  const dominant = Object.entries(value).sort((a, b) => b[1] - a[1])[0][0];
  let verdicts;
  if (stress > 0.35) {
    verdicts = [
      `${time_cost_seconds}s of cortisol you didn't need`,
      `${time_cost_seconds}s of stress-inducing content`,
      `Your fight-or-flight just earned someone engagement`,
      `High stress content — ${time_cost_seconds}s of tension`,
    ];
  } else if (dominant === 'waste') {
    verdicts = [
      `${time_cost_seconds}s of empty calories`,
      `Engagement bait — ${time_cost_seconds}s you won't get back`,
      `This tweet costs ${time_cost_seconds}s and returns nothing`,
    ];
  } else if (dominant === 'learning') {
    verdicts = [
      `${time_cost_seconds}s well spent — genuine information`,
      `Worth the ${time_cost_seconds}s — real signal`,
    ];
  } else if (dominant === 'entertainment') {
    verdicts = [
      `${time_cost_seconds}s of genuine entertainment`,
      `Fair trade — ${time_cost_seconds}s for a real laugh`,
    ];
  } else if (dominant === 'connection') {
    verdicts = [
      `${time_cost_seconds}s of real human connection`,
      `Worth it — genuine warmth`,
    ];
  } else {
    verdicts = [`${time_cost_seconds}s — mixed bag`];
  }

  const idx = Math.floor(rng() * verdicts.length);
  return {
    value,
    stress,
    viewpoints,
    time_cost_seconds,
    verdict: verdicts[idx],
    _source: 'heuristic (offline)',
  };
}

// ── Request processing ───────────────────────────────────────────────

async function processRequest(tweetText, settings) {
  const cacheKey = hashText(tweetText);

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
      result = await callClaudeDirect(tweetText, settings.apiKey);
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

  // Update session
  await updateSession(result);

  return result;
}

function drainQueue() {
  while (requestQueue.length > 0 && inflightCount < MAX_CONCURRENT) {
    const { tweetText, settings, resolve, reject } = requestQueue.shift();
    inflightCount++;
    processRequest(tweetText, settings)
      .then(resolve)
      .catch(reject)
      .finally(() => {
        inflightCount--;
        drainQueue();
      });
  }
}

function enqueueRequest(tweetText, settings) {
  return new Promise((resolve, reject) => {
    requestQueue.push({ tweetText, settings, resolve, reject });
    drainQueue();
  });
}

// ── Message listener ─────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'FEEDCHECK_PREDICT') {
    (async () => {
      try {
        if (!sessionReady) await sessionReadyPromise;
        const settings = await getSettings();
        if (!settings.enabled) {
          sendResponse({ error: 'FeedCheck is disabled' });
          return;
        }
        const result = await enqueueRequest(message.tweetText, settings);
        sendResponse({ data: result });
      } catch (err) {
        sendResponse({ error: err.message });
      }
    })();
    return true;
  }

  if (message.type === 'FEEDCHECK_GET_SETTINGS') {
    getSettings().then((settings) => {
      const endpoint = (settings.apiEndpoint || HOSTED_ENDPOINT || '').trim();
      const hasBackend = (endpoint.length > 0 && !endpoint.includes('your-username')) || !!settings.apiKey;
      sendResponse({ data: settings, hasBackend });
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
