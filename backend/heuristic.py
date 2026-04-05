"""
FeedCheck heuristic predictor — no API key required.

Uses keyword/sentiment analysis to estimate:
- stress level (0-1)
- value breakdown (learning, entertainment, connection, waste)
- viewpoint buckets
- time cost estimate
- verdict sentence
"""

from __future__ import annotations

import hashlib
import random
from typing import Any

# ── Viewpoint buckets (the echo-chamber axis) ──────────────────────────
VIEWPOINT_BUCKETS = [
    "tech optimism",
    "tech skepticism",
    "political left",
    "political right",
    "finance/crypto",
    "health mainstream",
    "health alternative",
    "culture progressive",
    "culture traditional",
    "science/academic",
    "sports/entertainment",
    "personal/lifestyle",
]

# ── Stress lexicons ────────────────────────────────────────────────────
_STRESS_LEXICONS: dict[str, list[str]] = {
    "outrage": [
        "absurd", "angry", "awful", "corrupt", "criminal", "cruel", "despicable",
        "disgusting", "embarrassing", "evil", "exploit", "fraud", "furious",
        "greed", "horrible", "hypocrisy", "idiot", "illegal", "immoral",
        "incompetent", "injustice", "insane", "liar", "lie", "manipulate",
        "outrage", "pathetic", "predator", "propaganda", "racist", "rage",
        "scandal", "scam", "shame", "sick", "steal", "stupid", "terrible",
        "trash", "unfair", "unforgivable", "vile", "wrong",
    ],
    "fear": [
        "afraid", "alarming", "anxiety", "attack", "banned", "bomb", "catastrophe",
        "collapse", "crash", "crisis", "danger", "dead", "death", "destroy",
        "disaster", "doom", "emergency", "enemy", "explode", "fatal", "fear",
        "fight", "fire", "flood", "gun", "harm", "horror", "hurt",
        "kill", "knife", "murder", "panic", "perp", "poison", "risk", "scared",
        "shock", "stab", "suffer", "terror", "threat", "toxic", "trauma",
        "victim", "violence", "violent", "virus", "war", "warning", "weapon", "worry",
    ],
    "pressure": [
        "grind", "hustle", "obsess", "no excuses", "discipline", "sigma",
        "10x", "grindset", "weak", "lazy", "pathetic", "soft", "loser",
        "behind", "failing", "wasting", "missed", "too late", "wake up",
    ],
}

# ── Value lexicons ─────────────────────────────────────────────────────
_VALUE_LEXICONS: dict[str, list[str]] = {
    "learning": [
        "according", "algorithm", "analysis", "cause", "compare", "context",
        "correlate", "data", "demonstrate", "effect", "estimate", "evaluate",
        "evidence", "example", "explain", "fact", "figure", "hypothesis",
        "implication", "logic", "moreover", "nuance", "observe", "percent",
        "proof", "prove", "reason", "research", "result", "science",
        "significant", "source", "statistic", "study", "theory", "therefore",
        "variable", "insight", "paper", "peer-reviewed", "methodology",
        "framework", "concept", "principle", "fundamental",
    ],
    "entertainment": [
        "lol", "lmao", "haha", "funny", "hilarious", "joke", "comedy",
        "meme", "parody", "satire", "wholesome", "cute", "adorable",
        "amazing", "beautiful", "art", "music", "movie", "show", "game",
        "play", "watch", "listen", "enjoy", "fun", "laugh", "smile",
        "creative", "brilliant", "legendary", "iconic",
    ],
    "connection": [
        "agree", "relate", "same", "feel", "together", "community", "support",
        "help", "share", "friend", "family", "love", "care", "empathy",
        "understand", "grateful", "thankful", "appreciate", "kind", "hug",
        "proud", "celebrate", "congrats", "welcome", "miss", "remember",
        "tribute", "honor", "inspire", "encourage", "solidarity",
    ],
    "waste": [
        "ratio", "cope", "seethe", "clown", "mid", "L", "W", "based",
        "cringe", "cancel", "cancelled", "stan", "fam", "slay", "ong",
        "no cap", "fr fr", "bait", "ragebait", "engagement", "impressions",
        "follow me", "subscribe", "link in bio", "dm me", "thread",
        "giveaway", "retweet", "like and", "follow and", "hot take",
        "unpopular opinion", "controversial", "fight me",
    ],
}

# ── Viewpoint keyword map ──────────────────────────────────────────────
_VIEWPOINT_KEYWORDS: dict[str, list[str]] = {
    "tech optimism": [
        "ai", "artificial intelligence", "innovation", "startup", "disrupt",
        "scale", "automate", "future", "progress", "breakthrough", "agi",
        "exponential", "moore", "singularity", "bullish",
    ],
    "tech skepticism": [
        "surveillance", "privacy", "monopoly", "big tech", "dystopia",
        "replace jobs", "automation threat", "ai risk", "alignment",
        "regulation", "antitrust", "bias", "deepfake",
    ],
    "political left": [
        "equity", "inequality", "workers", "union", "universal basic",
        "medicare", "progressive", "social justice", "systemic", "marginalized",
        "redistribute", "billionaire", "living wage", "climate justice",
    ],
    "political right": [
        "freedom", "liberty", "deregulate", "free market", "patriot",
        "traditional", "border", "second amendment", "constitution",
        "small government", "taxes", "woke", "meritocracy",
    ],
    "finance/crypto": [
        "bitcoin", "crypto", "ethereum", "defi", "nft", "blockchain",
        "stock", "invest", "market", "bull", "bear", "portfolio",
        "dividend", "yield", "inflation", "fed", "interest rate",
    ],
    "health mainstream": [
        "vaccine", "cdc", "fda", "clinical trial", "peer reviewed",
        "evidence based", "doctor", "physician", "prescription",
        "therapy", "diagnosis", "treatment", "medical",
    ],
    "health alternative": [
        "natural", "holistic", "detox", "cleanse", "supplement",
        "organic", "big pharma", "alternative medicine", "homeopathic",
        "essential oil", "gut health", "biohack",
    ],
    "culture progressive": [
        "representation", "inclusion", "diverse", "lgbtq", "pronouns",
        "intersectional", "ally", "privilege", "awareness", "empowerment",
    ],
    "culture traditional": [
        "family values", "tradition", "heritage", "faith", "church",
        "marriage", "parenting", "conservative", "morals", "virtue",
    ],
    "science/academic": [
        "study", "research", "paper", "peer", "journal", "hypothesis",
        "experiment", "data", "methodology", "findings", "conclusion",
        "professor", "university", "phd",
    ],
    "sports/entertainment": [
        "game", "score", "win", "championship", "playoff", "season",
        "player", "coach", "mvp", "draft", "trade", "concert", "album",
        "tour", "box office", "streaming", "netflix", "premiere",
    ],
    "personal/lifestyle": [
        "morning routine", "self care", "journal", "meditate", "workout",
        "recipe", "travel", "outfit", "aesthetic", "vlog", "day in",
        "routine", "productivity", "habits", "goals",
    ],
}


def _seed_from_text(text: str) -> int:
    return int(hashlib.md5(text.encode()).hexdigest()[:8], 16)


def _score_lexicon(text_lower: str, words: set[str], keywords: list[str]) -> int:
    hits = 0
    for kw in keywords:
        if " " in kw:
            if kw in text_lower:
                hits += 1
        elif kw in words:
            hits += 1
    return hits


def predict_heuristic(tweet_text: str) -> dict[str, Any]:
    """Return a prediction dict matching the FeedCheck response shape."""
    text = tweet_text.strip()
    if not text:
        text = "empty"

    rng = random.Random(_seed_from_text(text))
    lower = text.lower()
    words = set(lower.split())

    # ── Stress — each hit contributes significantly ──
    stress_total = 0
    for cat_keywords in _STRESS_LEXICONS.values():
        stress_total += _score_lexicon(lower, words, cat_keywords)

    raw_stress = min(1.0, stress_total * 0.18)
    stress = round(0.03 + raw_stress * 0.95 + rng.uniform(-0.03, 0.03), 2)
    stress = max(0.0, min(1.0, stress))

    # ── Value breakdown ──
    value_scores: dict[str, int] = {}
    for cat, kws in _VALUE_LEXICONS.items():
        value_scores[cat] = _score_lexicon(lower, words, kws)

    # Stress keywords also count as waste hits
    value_scores["waste"] = value_scores.get("waste", 0) + stress_total

    total_value_hits = sum(value_scores.values()) or 1
    value: dict[str, float] = {}
    for cat in ("learning", "entertainment", "connection", "waste"):
        raw = value_scores.get(cat, 0) / total_value_hits
        # High stress suppresses positive categories
        if cat != "waste" and stress > 0.3:
            raw *= max(0.1, 1.0 - stress)
        value[cat] = round(max(0.0, min(1.0, raw + rng.uniform(-0.03, 0.03))), 2)

    # If nothing matched, assign moderate waste
    if sum(v for k, v in value_scores.items() if k != "waste") == 0 and stress_total == 0:
        value = {
            "learning": round(rng.uniform(0.05, 0.15), 2),
            "entertainment": round(rng.uniform(0.10, 0.25), 2),
            "connection": round(rng.uniform(0.05, 0.15), 2),
            "waste": round(rng.uniform(0.35, 0.55), 2),
        }

    # ── Viewpoints ──
    viewpoints: list[str] = []
    vp_scores: list[tuple[str, int]] = []
    for bucket, kws in _VIEWPOINT_KEYWORDS.items():
        hits = _score_lexicon(lower, words, kws)
        if hits > 0:
            vp_scores.append((bucket, hits))
    vp_scores.sort(key=lambda x: -x[1])
    viewpoints = [vp[0] for vp in vp_scores[:3]]
    if not viewpoints:
        viewpoints = [rng.choice(["personal/lifestyle", "sports/entertainment"])]

    # ── Time cost ──
    word_count = len(text.split())
    time_cost_seconds = max(3, int(word_count / 3.5))

    # ── Verdict ──
    dominant_value = max(value, key=lambda k: value[k])
    if stress > 0.35:
        verdicts = [
            f"{time_cost_seconds} seconds of cortisol you didn't need",
            f"{time_cost_seconds}s of stress-inducing content",
            f"Your fight-or-flight just earned someone engagement",
            f"High stress content — {time_cost_seconds}s of tension",
        ]
    elif dominant_value == "waste":
        verdicts = [
            f"{time_cost_seconds} seconds of empty calories",
            f"Engagement bait — {time_cost_seconds}s you won't get back",
            f"{time_cost_seconds}s of noise disguised as signal",
            f"This tweet costs {time_cost_seconds}s and returns nothing",
        ]
    elif dominant_value == "learning":
        verdicts = [
            f"{time_cost_seconds}s well spent — genuine information",
            f"Actual substance here — {time_cost_seconds}s of learning",
            f"Worth the {time_cost_seconds}s — real signal",
        ]
    elif dominant_value == "entertainment":
        verdicts = [
            f"{time_cost_seconds}s of genuine entertainment",
            f"Fair trade — {time_cost_seconds}s for a real laugh",
            f"Harmless fun, {time_cost_seconds}s",
        ]
    elif dominant_value == "connection":
        verdicts = [
            f"{time_cost_seconds}s of real human connection",
            f"Worth it — {time_cost_seconds}s of genuine warmth",
            f"Authentic connection, {time_cost_seconds}s well used",
        ]
    else:
        verdicts = [f"{time_cost_seconds}s — mixed bag"]

    verdict = rng.choice(verdicts)

    return {
        "value": value,
        "stress": stress,
        "viewpoints": viewpoints,
        "time_cost_seconds": time_cost_seconds,
        "verdict": verdict,
    }
