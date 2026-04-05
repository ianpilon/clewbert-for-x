# FeedCheck — Personal Wellness Tool for Twitter/X

A Chrome extension that analyzes every tweet in your feed for its real impact on your wellbeing. FeedCheck combines three features into one tool:

- **Time-Value Analysis** — Is this tweet worth your time? See a breakdown of learning, entertainment, connection, and waste for every post.
- **Doom-Scroll Tracking** — A cumulative stress meter that fills up as you scroll through high-stress content. Get alerted when your cortisol exposure is spiking.
- **Echo Chamber Detection** — Tracks the diversity of viewpoints in your feed across 12 categories. Flags when you're stuck in an information bubble.

---

## How It Works

FeedCheck injects a wellness analysis widget below every tweet in your feed. Each tweet gets:

- A **verdict** — a pithy one-liner about the tweet's real value ("Boxing drama with emotional twist delivers solid sports entertainment value")
- A **stress dot** — green/amber/red at a glance
- **Value bars** — learning, entertainment, connection, waste percentages
- **Viewpoint pills** — which perspective buckets the tweet falls into
- **Reading time** estimate

A **floating session dashboard** in the bottom-right tracks your cumulative session: doom-scroll score, time-value ratio, and echo chamber diversity with arc gauges. Alert banners fire when thresholds are crossed.

### Analysis Engine

FeedCheck uses **Claude** (Anthropic) for semantic analysis of the full tweet context — not keyword matching. Claude understands that "I love you" said before a boxing knockout is sports entertainment, not genuine human connection.

The analysis chain:

1. **Custom backend** — if you self-host the FastAPI server (`POST /predict`)
2. **Claude API direct** — if an API key is configured in the popup (calls `api.anthropic.com` directly from the extension with model fallback chain)
3. **Local heuristic** — keyword-based fallback for fully offline use (no API needed)

Results are cached in memory (500 entries, FIFO eviction). Session state persists via `chrome.storage.session` (survives service worker hibernation, clears on browser close).

---

## Quick Start

### 1. Install the Extension

```bash
git clone https://github.com/ianpilon/inline-x-post-analysis-chrome-extention.git
cd inline-x-post-analysis-chrome-extention
# No build step — vanilla JS
```

1. Open `chrome://extensions` → enable **Developer mode**
2. **Load unpacked** → select the `extension` folder
3. Open [x.com](https://x.com)

### 2. Add your Claude API key (recommended)

Click the FeedCheck extension icon → **Overrides** → paste your Anthropic API key (`sk-ant-...`). This enables full semantic analysis via Claude.

Without a key, FeedCheck falls back to the built-in heuristic engine (instant, offline, but keyword-based).

### 3. Optional: Self-host the backend

```bash
cd backend
pip install -r requirements.txt
export ANTHROPIC_API_KEY=sk-ant-...
uvicorn main:app --host 0.0.0.0 --port 8000
```

Set the backend URL in the popup Overrides or in `config.local.js`.

---

## Architecture

```
┌──────────────────────────────────────────────────────────────────┐
│ X / Twitter DOM                                                   │
│   content.js → FeedCheckTweetWidget (per-tweet analysis)          │
│              → FeedCheckSessionWidget (floating dashboard)        │
└────────────────────────┬─────────────────────────────────────────┘
                         │ chrome.runtime.sendMessage
┌────────────────────────▼─────────────────────────────────────────┐
│ service-worker.js                                                 │
│   Backend fetch → Claude direct → predictHeuristic                │
│   Session state (chrome.storage.session) · in-memory cache        │
└────────────────────────┬─────────────────────────────────────────┘
                         │ HTTPS POST /predict (when configured)
┌────────────────────────▼─────────────────────────────────────────┐
│ FastAPI main.py                                                   │
│   Claude (model chain) → heuristic.py                             │
│   cache.py · optional Upstash Redis                               │
└──────────────────────────────────────────────────────────────────┘
```

---

## Data Shape

Every tweet analysis returns:

```json
{
  "value": {
    "learning": 0.25,
    "entertainment": 0.75,
    "connection": 0.10,
    "waste": 0.0
  },
  "stress": 0.25,
  "viewpoints": ["sports/entertainment"],
  "time_cost_seconds": 15,
  "verdict": "Boxing drama with emotional twist delivers solid sports entertainment value."
}
```

Session state tracks cumulative metrics:

| Metric | Derivation |
|--------|------------|
| Doom-scroll score | `(totalStress / tweetCount) * 100` → 0-100 |
| Time-value ratio | `timeWellSpent / timeSpent` → 0-1 |
| Echo chamber score | `viewpointsSeen.length / 12` → 0-1 |

---

## File Structure

```
├── extension/
│   ├── manifest.json
│   ├── background/
│   │   ├── service-worker.js       # prediction routing, Claude, heuristic, session state
│   │   ├── config.example.js       # copy → config.local.js (gitignored)
│   │   └── config.local.js         # FEEDCHECK_HOSTED_ENDPOINT (do not commit)
│   ├── content/
│   │   ├── content.js              # tweet injection, widget wiring, MutationObserver
│   │   ├── tweet-widget.js         # per-tweet analysis widget (pure DOM/CSS)
│   │   ├── session-widget.js       # floating session dashboard with arc gauges
│   │   └── content.css             # fc-* classes, teal/amber/red palette
│   ├── popup/
│   │   ├── popup.html              # settings + session stats
│   │   └── popup.js
│   └── assets/
│
├── backend/
│   ├── main.py                     # FastAPI /predict, /health
│   ├── heuristic.py                # keyword-based fallback engine
│   ├── cache.py                    # Redis/Upstash or in-memory LRU
│   ├── modal_app.py                # Modal deployment config
│   ├── requirements.txt
│   └── tests/
│
└── README.md
```

---

## Tech Stack

| Layer | Technology |
|-------|------------|
| Extension | Chrome Manifest V3, vanilla JS, pure CSS/DOM (no frameworks) |
| Analysis | Claude (Anthropic) for semantic understanding, keyword heuristic fallback |
| UI | Per-tweet widget + floating session dashboard with CSS conic-gradient gauges |
| Session | `chrome.storage.session` (persists across service worker hibernation) |
| Backend | FastAPI, optional Anthropic, optional Upstash Redis cache |

---

## Viewpoint Buckets

FeedCheck classifies tweets into 12 viewpoint categories for echo chamber detection:

`tech optimism` · `tech skepticism` · `political left` · `political right` · `finance/crypto` · `health mainstream` · `health alternative` · `culture progressive` · `culture traditional` · `science/academic` · `sports/entertainment` · `personal/lifestyle`

---

## Alert Thresholds

| Alert | Trigger |
|-------|---------|
| Stress | Doom-scroll score > 60 after 5+ tweets |
| Echo chamber | Viewpoint diversity < 20% after 15+ tweets |
| Time waste | Value ratio < 30% after 10+ tweets |

---

## Design

Dark background (`#08080a`), wellness-focused color palette:

- **Teal `#00bfa5`** — positive, good value, low stress
- **Amber `#ffab00`** — caution, moderate
- **Red `#ff1744`** — alerts, high stress, waste
- **Fonts:** Inter (UI) + JetBrains Mono (data)

---

## License

MIT

---

<sub>FeedCheck is a remix of [Mindmap](https://github.com/michaelmazilu/mindmap) by Michael Mazilu — a Chrome extension that predicted brain region activations from tweets using Three.js and TRIBE v2. The injection architecture (MutationObserver, service worker routing, 3-tier fallback) was preserved; the analysis layer, UI, and data model were fully replaced.</sub>
