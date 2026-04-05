"""
FeedCheck Backend — FastAPI server for tweet wellness analysis.

Analyzes tweets for stress level, value breakdown, viewpoint classification,
time cost, and verdict. Uses Claude when available, falls back to heuristic.
"""

import hashlib
import json
import logging
import os
import re
from contextlib import asynccontextmanager
from typing import Any, Optional

import anthropic
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, field_validator

from cache import ActivationCache
from heuristic import predict_heuristic

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    yield


app = FastAPI(title="FeedCheck API", version="2.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["POST", "GET"],
    allow_headers=["*"],
)

cache = ActivationCache()
claude_client: Optional[anthropic.Anthropic] = None

_MODEL_CHAIN_DEFAULT = [
    "claude-3-5-haiku-20241022",
    "claude-3-5-sonnet-20241022",
    "claude-3-haiku-20240307",
    "claude-sonnet-4-20250514",
]


def _sanitize_api_key(raw: Optional[str]) -> str:
    if not raw:
        return ""
    k = raw.strip()
    if len(k) >= 2 and k[0] == k[-1] and k[0] in "\"'":
        k = k[1:-1].strip()
    k = k.replace("\r", "").replace("\n", "").strip()
    return k


def _discover_model_ids(client: anthropic.Anthropic) -> list[str]:
    try:
        page = client.models.list(limit=100)
        ids: list[str] = []
        for item in page.data:
            mid = getattr(item, "id", None)
            if isinstance(mid, str) and mid.startswith("claude-"):
                ids.append(mid)

        def rank(m: str) -> tuple:
            ml = m.lower()
            if "haiku" in ml:
                return (0, m)
            if "sonnet" in ml:
                return (1, m)
            if "opus" in ml:
                return (2, m)
            return (3, m)

        ids.sort(key=rank)
        if ids:
            logger.info("Discovered %s Claude model(s) for this key", len(ids))
        return ids
    except Exception as e:
        logger.warning("models.list failed: %s", e)
        return []


def _model_candidates(client: anthropic.Anthropic) -> list[str]:
    discovered = _discover_model_ids(client)
    env = os.environ.get("ANTHROPIC_MODEL", "").strip()
    seen: set[str] = set()
    out: list[str] = []
    if env:
        out.append(env)
        seen.add(env)
    for m in discovered:
        if m not in seen:
            out.append(m)
            seen.add(m)
    for m in _MODEL_CHAIN_DEFAULT:
        if m not in seen:
            out.append(m)
            seen.add(m)
    return out


CLAUDE_PROMPT_TEMPLATE = """You are a social media wellness analysis engine. Analyze this tweet and assess its impact on the reader's wellbeing. Return ONLY valid JSON, no other text.

Format:
{"value":{"learning":0.XX,"entertainment":0.XX,"connection":0.XX,"waste":0.XX},"stress":0.XX,"viewpoints":["bucket1","bucket2"],"time_cost_seconds":N,"verdict":"One sentence, max 15 words"}

Rules:
- value: four floats 0.0-1.0 representing how much of each the tweet delivers. They don't need to sum to 1.
  - learning: genuine information, insight, education
  - entertainment: humor, art, creativity, genuine amusement
  - connection: empathy, community, shared experience, support
  - waste: engagement bait, empty provocation, rage farming, hollow takes
- stress: 0.0 (calm) to 1.0 (fight-or-flight). High for outrage bait, fear, shaming, pressure tactics.
- viewpoints: 1-3 from ONLY these buckets: tech optimism, tech skepticism, political left, political right, finance/crypto, health mainstream, health alternative, culture progressive, culture traditional, science/academic, sports/entertainment, personal/lifestyle
- time_cost_seconds: estimated reading time (word count / 3.5, minimum 3)
- verdict: pithy one-liner about the tweet's value-for-time. Be honest and direct. Examples: "12 seconds of manufactured outrage", "Worth the read — actual data", "Engagement bait dressed as wisdom"

Tweet:
__TWEET_BODY__"""


class PredictRequest(BaseModel):
    tweet_text: str


class ValueBreakdown(BaseModel):
    learning: float
    entertainment: float
    connection: float
    waste: float

    @field_validator("learning", "entertainment", "connection", "waste", mode="before")
    @classmethod
    def coerce_float(cls, v: Any) -> float:
        if v is None:
            return 0.0
        try:
            return max(0.0, min(1.0, float(v)))
        except (TypeError, ValueError):
            return 0.0


class PredictResponse(BaseModel):
    value: ValueBreakdown
    stress: float
    viewpoints: list[str]
    time_cost_seconds: int
    verdict: str

    @field_validator("stress", mode="before")
    @classmethod
    def coerce_stress(cls, v: Any) -> float:
        if v is None:
            return 0.5
        try:
            return max(0.0, min(1.0, float(v)))
        except (TypeError, ValueError):
            return 0.5

    @field_validator("time_cost_seconds", mode="before")
    @classmethod
    def coerce_time(cls, v: Any) -> int:
        try:
            return max(3, int(v))
        except (TypeError, ValueError):
            return 5


def get_claude_client() -> anthropic.Anthropic:
    global claude_client
    if claude_client is None:
        api_key = _sanitize_api_key(os.environ.get("ANTHROPIC_API_KEY"))
        if not api_key:
            raise HTTPException(
                status_code=503,
                detail="ANTHROPIC_API_KEY not configured on server",
            )
        claude_client = anthropic.Anthropic(api_key=api_key)
    return claude_client


def hash_text(text: str) -> str:
    return hashlib.sha256(text.strip().lower().encode()).hexdigest()[:16]


def extract_text_from_message(response: Any) -> str:
    parts: list[str] = []
    for block in response.content:
        btype = getattr(block, "type", None)
        if btype == "text":
            parts.append(getattr(block, "text", "") or "")
    text = "".join(parts).strip()
    if text:
        return text
    if response.content:
        first = response.content[0]
        if hasattr(first, "text"):
            return (first.text or "").strip()
    raise HTTPException(status_code=502, detail="Claude response contained no text output")


def parse_prediction_json(raw_text: str) -> dict:
    s = raw_text.strip()
    if s.startswith("```"):
        s = re.sub(r"^```(?:json)?\s*", "", s, flags=re.IGNORECASE)
        s = re.sub(r"\s*```\s*$", "", s)
    start = s.find("{")
    end = s.rfind("}")
    if start == -1 or end <= start:
        raise ValueError("No JSON object found in model output")
    return json.loads(s[start : end + 1])


VALID_VIEWPOINTS = {
    "tech optimism", "tech skepticism", "political left", "political right",
    "finance/crypto", "health mainstream", "health alternative",
    "culture progressive", "culture traditional", "science/academic",
    "sports/entertainment", "personal/lifestyle",
}


def normalize_prediction(data: dict) -> dict:
    # Value
    raw_value = data.get("value", {})
    if not isinstance(raw_value, dict):
        raw_value = {}
    value = {}
    for k in ("learning", "entertainment", "connection", "waste"):
        try:
            value[k] = max(0.0, min(1.0, float(raw_value.get(k, 0.0))))
        except (TypeError, ValueError):
            value[k] = 0.0

    # Stress
    try:
        stress = max(0.0, min(1.0, float(data.get("stress", 0.5))))
    except (TypeError, ValueError):
        stress = 0.5

    # Viewpoints
    raw_vp = data.get("viewpoints", [])
    if not isinstance(raw_vp, list):
        raw_vp = []
    viewpoints = [str(v).lower().strip() for v in raw_vp if str(v).lower().strip() in VALID_VIEWPOINTS]
    if not viewpoints:
        viewpoints = ["personal/lifestyle"]

    # Time cost
    try:
        time_cost = max(3, int(data.get("time_cost_seconds", 5)))
    except (TypeError, ValueError):
        time_cost = 5

    # Verdict
    verdict = str(data.get("verdict", "")).strip()[:200]
    if not verdict:
        verdict = f"{time_cost}s — mixed signals"

    return {
        "value": value,
        "stress": round(stress, 2),
        "viewpoints": viewpoints[:3],
        "time_cost_seconds": time_cost,
        "verdict": verdict,
    }


def _try_claude(text: str, cache_key: str) -> Optional[dict]:
    try:
        client = get_claude_client()
    except HTTPException:
        logger.info("No Claude API key configured — using heuristic")
        return None

    prompt = CLAUDE_PROMPT_TEMPLATE.replace(
        "__TWEET_BODY__",
        json.dumps(text, ensure_ascii=False),
    )

    def _create(model_id: str):
        return client.messages.create(
            model=model_id,
            max_tokens=512,
            messages=[
                {
                    "role": "user",
                    "content": [{"type": "text", "text": prompt}],
                }
            ],
        )

    response = None
    candidates = _model_candidates(client)

    for model_id in candidates:
        try:
            response = _create(model_id)
            break
        except anthropic.APIStatusError as e:
            if e.status_code in (400, 401, 403, 404, 429):
                logger.warning("Anthropic %s for model=%s: %s", e.status_code, model_id,
                               getattr(e, "message", str(e))[:200])
                continue
            logger.exception("Anthropic API error %s", e.status_code)
            return None
        except Exception:
            logger.exception("Claude call failed")
            return None

    if response is None:
        return None

    try:
        raw_text = extract_text_from_message(response)
    except HTTPException:
        return None

    try:
        parsed = parse_prediction_json(raw_text)
        return normalize_prediction(parsed)
    except (json.JSONDecodeError, ValueError) as e:
        logger.warning("Bad JSON from Claude: %s", e)
        return None


@app.post("/predict", response_model=PredictResponse)
async def predict(req: PredictRequest):
    text = req.tweet_text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="Empty tweet text")
    if len(text) > 4000:
        text = text[:4000]

    cache_key = hash_text(text)

    cached = cache.get(cache_key)
    if cached:
        try:
            return PredictResponse(**normalize_prediction(cached))
        except Exception:
            pass

    normalized = _try_claude(text, cache_key)
    source = "claude"

    if normalized is None:
        logger.info("Claude unavailable — heuristic engine")
        normalized = normalize_prediction(predict_heuristic(text))
        source = "heuristic"

    out = PredictResponse(**normalized)
    cache.set(cache_key, normalized, ttl=604800)
    logger.info("Prediction served via %s for hash=%s", source, cache_key)
    return out


@app.get("/health")
async def health():
    return {"status": "ok", "version": "2.0.0", "name": "FeedCheck"}
