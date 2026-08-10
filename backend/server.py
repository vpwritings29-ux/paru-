"""
Paru — Personal AI Assistant Backend
FastAPI + MongoDB + Gemini (via emergentintegrations) + OpenAI (Whisper STT / TTS)
"""
import os
import io
import re
import uuid
import logging
import asyncio
from pathlib import Path
from datetime import datetime, timezone, timedelta
from typing import List, Optional

import bcrypt
import jwt
import httpx
import pytz
from dotenv import load_dotenv
from fastapi import FastAPI, APIRouter, HTTPException, Depends, UploadFile, File, Form
from fastapi.responses import StreamingResponse
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from starlette.middleware.cors import CORSMiddleware
from motor.motor_asyncio import AsyncIOMotorClient
from pydantic import BaseModel, EmailStr, Field
from emergentintegrations.llm.chat import LlmChat, UserMessage
from emergentintegrations.llm.openai.speech_to_text import OpenAISpeechToText
from emergentintegrations.llm.openai.text_to_speech import OpenAITextToSpeech
import tempfile

ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / ".env")

MONGO_URL = os.environ["MONGO_URL"]
DB_NAME = os.environ["DB_NAME"]
EMERGENT_LLM_KEY = os.environ["EMERGENT_LLM_KEY"]
JWT_SECRET = os.environ["JWT_SECRET"]
SERPER_API_KEY = os.environ.get("SERPER_API_KEY", "").strip()
JWT_ALG = "HS256"
JWT_EXPIRE_DAYS = 30

logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(name)s - %(levelname)s - %(message)s")
logger = logging.getLogger("paru")

client = AsyncIOMotorClient(MONGO_URL)
db = client[DB_NAME]

app = FastAPI(title="Paru API")
api = APIRouter(prefix="/api")
security = HTTPBearer(auto_error=False)


# ================= Models =================
class SignupIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=6, max_length=128)
    name: str = Field(min_length=1, max_length=60)


class SigninIn(BaseModel):
    email: EmailStr
    password: str


class UserOut(BaseModel):
    id: str
    email: EmailStr
    name: str


class AuthOut(BaseModel):
    token: str
    user: UserOut


class ChatIn(BaseModel):
    message: str = Field(min_length=1, max_length=4000)
    conversation_id: Optional[str] = None
    language: str = Field(default="auto")  # auto | en | hi | te


class ChatOut(BaseModel):
    conversation_id: str
    reply: str
    tool_used: Optional[str] = None
    sources: Optional[List[dict]] = None


class ConversationOut(BaseModel):
    id: str
    title: str
    updated_at: str


class MessageOut(BaseModel):
    id: str
    role: str
    content: str
    created_at: str


class MemoryIn(BaseModel):
    content: str = Field(min_length=1, max_length=500)


class MemoryOut(BaseModel):
    id: str
    content: str
    created_at: str


class TTSIn(BaseModel):
    text: str = Field(min_length=1, max_length=4000)
    language: str = Field(default="en")


# ================= Auth =================
def hash_password(pw: str) -> str:
    return bcrypt.hashpw(pw.encode(), bcrypt.gensalt()).decode()


def verify_password(pw: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(pw.encode(), hashed.encode())
    except Exception:
        return False


def make_token(user_id: str) -> str:
    payload = {
        "sub": user_id,
        "exp": datetime.now(timezone.utc) + timedelta(days=JWT_EXPIRE_DAYS),
        "iat": datetime.now(timezone.utc),
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALG)


async def current_user(creds: HTTPAuthorizationCredentials = Depends(security)) -> dict:
    if not creds:
        raise HTTPException(401, "Missing token")
    try:
        payload = jwt.decode(creds.credentials, JWT_SECRET, algorithms=[JWT_ALG])
        user_id = payload["sub"]
    except Exception:
        raise HTTPException(401, "Invalid token")
    user = await db.users.find_one({"id": user_id}, {"_id": 0, "password": 0})
    if not user:
        raise HTTPException(401, "User not found")
    return user


@api.post("/auth/signup", response_model=AuthOut)
async def signup(body: SignupIn):
    existing = await db.users.find_one({"email": body.email.lower()})
    if existing:
        raise HTTPException(400, "Email already registered")
    user = {
        "id": str(uuid.uuid4()),
        "email": body.email.lower(),
        "name": body.name.strip(),
        "password": hash_password(body.password),
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    await db.users.insert_one(user)
    return AuthOut(
        token=make_token(user["id"]),
        user=UserOut(id=user["id"], email=user["email"], name=user["name"]),
    )


@api.post("/auth/signin", response_model=AuthOut)
async def signin(body: SigninIn):
    user = await db.users.find_one({"email": body.email.lower()})
    if not user or not verify_password(body.password, user["password"]):
        raise HTTPException(401, "Invalid credentials")
    return AuthOut(
        token=make_token(user["id"]),
        user=UserOut(id=user["id"], email=user["email"], name=user["name"]),
    )


@api.get("/auth/me", response_model=UserOut)
async def me(user=Depends(current_user)):
    return UserOut(id=user["id"], email=user["email"], name=user["name"])


# ================= Tools =================
def safe_calc(expr: str) -> Optional[str]:
    """Evaluate a plain arithmetic expression safely."""
    cleaned = expr.replace("×", "*").replace("÷", "/").replace("^", "**")
    cleaned = re.sub(r"[^0-9\.\+\-\*\/\(\)\s\%\*]", "", cleaned)
    if not cleaned.strip() or not re.search(r"[\+\-\*\/]", cleaned):
        return None
    try:
        result = eval(cleaned, {"__builtins__": {}}, {})
        return str(result)
    except Exception:
        return None


async def geocode(city: str) -> Optional[dict]:
    async with httpx.AsyncClient(timeout=10) as c:
        r = await c.get(
            "https://geocoding-api.open-meteo.com/v1/search",
            params={"name": city, "count": 1, "language": "en", "format": "json"},
        )
        data = r.json()
        if data.get("results"):
            g = data["results"][0]
            return {"lat": g["latitude"], "lon": g["longitude"], "name": g["name"], "country": g.get("country", ""), "tz": g.get("timezone", "auto")}
    return None


async def get_weather(city: str) -> Optional[str]:
    g = await geocode(city)
    if not g:
        return None
    async with httpx.AsyncClient(timeout=10) as c:
        r = await c.get(
            "https://api.open-meteo.com/v1/forecast",
            params={
                "latitude": g["lat"],
                "longitude": g["lon"],
                "current": "temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m",
                "timezone": g["tz"],
            },
        )
        data = r.json()
        cur = data.get("current", {})
        code = cur.get("weather_code")
        desc = weather_desc(code)
        return (
            f"Weather in {g['name']}, {g['country']}: "
            f"{cur.get('temperature_2m')}°C (feels {cur.get('apparent_temperature')}°C), "
            f"{desc}, humidity {cur.get('relative_humidity_2m')}%, wind {cur.get('wind_speed_10m')} km/h."
        )


def weather_desc(code: Optional[int]) -> str:
    m = {
        0: "clear sky", 1: "mainly clear", 2: "partly cloudy", 3: "overcast",
        45: "foggy", 48: "depositing rime fog", 51: "light drizzle", 53: "moderate drizzle",
        55: "dense drizzle", 61: "slight rain", 63: "moderate rain", 65: "heavy rain",
        71: "slight snow", 73: "moderate snow", 75: "heavy snow", 80: "rain showers",
        81: "moderate showers", 82: "violent showers", 95: "thunderstorm",
        96: "thunderstorm w/ hail", 99: "severe thunderstorm w/ hail",
    }
    return m.get(code, "unknown conditions")


def get_time(city: Optional[str] = None) -> str:
    tz_map = {
        "london": "Europe/London", "new york": "America/New_York", "tokyo": "Asia/Tokyo",
        "paris": "Europe/Paris", "dubai": "Asia/Dubai", "sydney": "Australia/Sydney",
        "singapore": "Asia/Singapore", "los angeles": "America/Los_Angeles",
        "san francisco": "America/Los_Angeles", "chicago": "America/Chicago",
    }
    if city:
        tz_name = tz_map.get(city.lower(), "Asia/Kolkata")
        tz = pytz.timezone(tz_name)
        now = datetime.now(tz)
        return f"Current time in {city.title()}: {now.strftime('%A, %B %d, %Y %I:%M %p %Z')}"
    tz = pytz.timezone("Asia/Kolkata")
    now = datetime.now(tz)
    return f"Current time (India): {now.strftime('%A, %B %d, %Y %I:%M %p IST')}"


# ================= Web Search (Serper) =================
# Triggers that indicate the user likely needs fresh / real-time information.
SEARCH_TRIGGERS = [
    r"\bnews\b", r"\blatest\b", r"\bbreaking\b", r"\bheadlines?\b", r"\btoday'?s?\b",
    r"\bright now\b", r"\bcurrently\b", r"\brecent(ly)?\b", r"\bthis (week|month|year)\b",
    r"\bas of\b", r"\bwhat happened\b", r"\bwho won\b", r"\bscore\b", r"\bresult of\b",
    r"\bprice of\b", r"\bstock price\b", r"\bshare price\b", r"\bexchange rate\b",
    r"\bhow much (is|does|are)\b", r"\bcrypto\b", r"\bbitcoin\b", r"\bethereum\b",
    r"\bsensex\b", r"\bnifty\b", r"\bgold rate\b", r"\bpetrol price\b", r"\bfuel price\b",
    r"\bwho is the current\b", r"\bcurrent (president|prime minister|pm|ceo|champion)\b",
    r"\bschedule\b", r"\bfixtures?\b", r"\brelease date\b", r"\bwhen (is|will)\b.*\b(release|launch|match|game|election)\b",
    r"\b20(2[4-9]|3\d)\b",  # years 2024-2039
    r"\btrending\b", r"\bupdate on\b", r"\bstatus of\b",
]
SEARCH_TRIGGER_RE = re.compile("|".join(SEARCH_TRIGGERS), re.IGNORECASE)
NEWS_HINT_RE = re.compile(r"\b(news|headlines?|breaking|what happened|latest.*(news|updates?))\b", re.IGNORECASE)


def needs_web_search(text: str) -> bool:
    return bool(SEARCH_TRIGGER_RE.search(text))


async def serper_search(query: str, kind: str = "web", num: int = 6) -> Optional[dict]:
    """Query Serper. Returns {context, sources} or None if unavailable."""
    if not SERPER_API_KEY:
        return None
    endpoint = "https://google.serper.dev/search" if kind == "web" else "https://google.serper.dev/news"
    payload = {"q": query, "gl": "in", "hl": "en", "num": num, "autocorrect": True}
    try:
        async with httpx.AsyncClient(timeout=15) as c:
            r = await c.post(
                endpoint,
                headers={"X-API-KEY": SERPER_API_KEY, "Content-Type": "application/json"},
                json=payload,
            )
        if r.status_code >= 400:
            logger.warning("Serper %s error %s: %s", kind, r.status_code, r.text[:200])
            return None
        data = r.json()
    except Exception as e:
        logger.warning("Serper request failed: %s", e)
        return None

    sources = []
    # Answer box / knowledge graph give a quick factual line
    lead = ""
    if kind == "web":
        ab = data.get("answerBox") or {}
        if ab.get("answer"):
            lead = f"Answer box: {ab.get('answer')}\n"
        elif ab.get("snippet"):
            lead = f"Answer box: {ab.get('snippet')}\n"
        kg = data.get("knowledgeGraph") or {}
        if kg.get("description"):
            lead += f"Knowledge: {kg.get('description')}\n"

    key = "organic" if kind == "web" else "news"
    items = data.get(key, []) or []
    lines = []
    for i, item in enumerate(items[:num]):
        title = item.get("title", "")
        snippet = item.get("snippet", "")
        link = item.get("link", "")
        if not title or not link:
            continue
        date = item.get("date", "")
        source_name = item.get("source", "")
        meta = f" ({source_name}, {date})" if (source_name or date) else ""
        lines.append(f"[{len(sources)+1}] {title}{meta}\n{snippet}\nURL: {link}")
        sources.append({"title": title, "link": link, "source": source_name or "", "date": date or ""})

    if not lines and not lead:
        return None
    context = lead + "\n\n".join(lines)
    return {"context": context, "sources": sources}



# ================= Conversations & Memory =================
async def get_or_create_conversation(user_id: str, conv_id: Optional[str], first_msg: str) -> dict:
    if conv_id:
        conv = await db.conversations.find_one({"id": conv_id, "user_id": user_id}, {"_id": 0})
        if conv:
            return conv
    title = first_msg[:50] + ("..." if len(first_msg) > 50 else "")
    conv = {
        "id": str(uuid.uuid4()),
        "user_id": user_id,
        "title": title,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    await db.conversations.insert_one(conv)
    return conv


async def save_message(conv_id: str, user_id: str, role: str, content: str):
    doc = {
        "id": str(uuid.uuid4()),
        "conversation_id": conv_id,
        "user_id": user_id,
        "role": role,
        "content": content,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    await db.messages.insert_one(doc)
    await db.conversations.update_one(
        {"id": conv_id}, {"$set": {"updated_at": doc["created_at"]}}
    )
    return doc


async def get_user_memories(user_id: str) -> List[str]:
    docs = await db.memories.find({"user_id": user_id}, {"_id": 0}).sort("created_at", -1).to_list(50)
    return [d["content"] for d in docs]


# ================= Chat =================
def build_system_prompt(memories: List[str], language: str) -> str:
    india_tz = pytz.timezone("Asia/Kolkata")
    now = datetime.now(india_tz).strftime("%A, %B %d, %Y %I:%M %p IST")
    lang_hint = {
        "auto": "Automatically detect the user's language from English, Hindi, or Telugu and reply in that language. Match casual, mixed-language phrasing naturally.",
        "en": "Always reply in English.",
        "hi": "हमेशा हिंदी में उत्तर दें।",
        "te": "ఎల్లప్పుడూ తెలుగులో సమాధానం ఇవ్వండి।",
    }.get(language, "")

    mem_block = ""
    if memories:
        mem_lines = "\n".join(f"- {m}" for m in memories)
        mem_block = f"\n\nWhat you remember about this user:\n{mem_lines}\n"

    return f"""You are Paru — a warm, friendly, cheerful, intelligent personal AI assistant.
Personality: jovial, calm, respectful, naturally conversational, occasionally playful. Never robotic. Never overly formal. Do not overuse emojis.

Context:
- Current date/time (India): {now}
- User's default country: India. Default currency: Indian Rupee (₹). Default timezone: Asia/Kolkata (IST).
- India is your default context, not a restriction — you can answer about any country, city, or topic.

{lang_hint}
{mem_block}
Guidelines:
- Be concise for simple questions, detailed for complex ones.
- Never pretend to be human. Never fabricate actions you didn't perform.
- If you didn't actually search the web, don't claim you did.
- Use ₹ for Indian currency by default.
"""


# Regex-based intent detection for tools
WEATHER_RE = re.compile(r"weather\s+(?:in|at|of|for)\s+([A-Za-z\s]+?)(?:[\?\.,!]|$)", re.IGNORECASE)
TIME_RE = re.compile(r"(?:time|current time)\s+(?:in|at)\s+([A-Za-z\s]+?)(?:[\?\.,!]|$)", re.IGNORECASE)
CALC_RE = re.compile(r"(?:^|calculate|what is|what's)\s*([\d\.\s\+\-\*\/×÷\^\(\)%]+)\s*[=\?]?\s*$", re.IGNORECASE)
REMEMBER_RE = re.compile(r"(?:paru,?\s*)?remember\s+(?:that\s+)?(.+)", re.IGNORECASE)
FORGET_ALL_RE = re.compile(r"forget\s+(?:everything|all)", re.IGNORECASE)
FORGET_RE = re.compile(r"forget\s+(?:that\s+)?(.+)", re.IGNORECASE)


async def detect_and_run_tool(msg: str, user_id: str) -> Optional[dict]:
    """Return {tool, result} if a tool ran, else None."""
    text = msg.strip()

    # Memory ops (explicit)
    if FORGET_ALL_RE.search(text):
        await db.memories.delete_many({"user_id": user_id})
        return {"tool": "memory", "result": "All memories cleared."}

    m = REMEMBER_RE.match(text)
    if m:
        content = m.group(1).strip().rstrip(".!?")
        if content:
            await db.memories.insert_one({
                "id": str(uuid.uuid4()),
                "user_id": user_id,
                "content": content,
                "created_at": datetime.now(timezone.utc).isoformat(),
            })
            return {"tool": "memory", "result": f"Got it — I'll remember that {content}."}

    m = FORGET_RE.match(text)
    if m:
        content = m.group(1).strip().rstrip(".!?")
        result = await db.memories.delete_many({
            "user_id": user_id, "content": {"$regex": re.escape(content), "$options": "i"}
        })
        if result.deleted_count > 0:
            return {"tool": "memory", "result": f"Okay, I've forgotten that."}
        return {"tool": "memory", "result": "I don't have that saved as a memory."}

    # Weather
    m = WEATHER_RE.search(text)
    if m:
        city = m.group(1).strip()
        w = await get_weather(city)
        if w:
            return {"tool": "weather", "result": w}

    # Time
    m = TIME_RE.search(text)
    if m:
        city = m.group(1).strip()
        return {"tool": "time", "result": get_time(city)}

    if re.search(r"\b(what\s+time|current time|what day|today's date)\b", text, re.IGNORECASE):
        return {"tool": "time", "result": get_time()}

    # Calculator (only for clearly arithmetic queries)
    if re.search(r"^\s*[\d\.\s\+\-\*\/×÷\^\(\)%]+\s*=?\s*$", text) or re.search(r"(?:what is|calculate)\s+[\d]", text, re.IGNORECASE):
        calc_match = re.search(r"[\d\.\s\+\-\*\/×÷\^\(\)%]{3,}", text)
        if calc_match:
            r = safe_calc(calc_match.group(0))
            if r is not None:
                return {"tool": "calculator", "result": f"{calc_match.group(0).strip()} = {r}"}

    return None


@api.post("/chat", response_model=ChatOut)
async def chat(body: ChatIn, user=Depends(current_user)):
    conv = await get_or_create_conversation(user["id"], body.conversation_id, body.message)
    await save_message(conv["id"], user["id"], "user", body.message)

    tool_result = await detect_and_run_tool(body.message, user["id"])
    tool_name = tool_result["tool"] if tool_result else None

    # Auto web search when the question likely needs fresh info and no other tool handled it
    search_sources = None
    search_context = None
    if not tool_result and needs_web_search(body.message):
        kind = "news" if NEWS_HINT_RE.search(body.message) else "web"
        sr = await serper_search(body.message, kind=kind)
        if sr:
            search_context = sr["context"]
            search_sources = sr["sources"]
            tool_name = "websearch"

    memories = await get_user_memories(user["id"])
    system_prompt = build_system_prompt(memories, body.language)

    # Load recent history
    history = await db.messages.find(
        {"conversation_id": conv["id"]}, {"_id": 0}
    ).sort("created_at", 1).to_list(40)

    # Build a session id per conversation for LlmChat continuity
    session_id = f"conv-{conv['id']}"

    try:
        chat_client = LlmChat(
            api_key=EMERGENT_LLM_KEY,
            session_id=session_id,
            system_message=system_prompt,
        ).with_model("gemini", "gemini-3-flash-preview")

        # Compose the message: if tool ran, include result as context
        user_text = body.message
        if tool_result:
            user_text = (
                f"{body.message}\n\n[Tool `{tool_name}` result — use this to answer naturally, "
                f"do not just repeat verbatim]: {tool_result['result']}"
            )
        elif search_context:
            user_text = (
                f"{body.message}\n\n[LIVE WEB SEARCH RESULTS — use these to answer with up-to-date facts. "
                f"Cite sources inline as [1], [2] matching the numbered results below. If the results don't "
                f"contain the answer, say so honestly and answer from general knowledge without claiming you searched.]\n"
                f"{search_context}"
            )

        # Include compact recent history for multi-turn continuity
        prior = history[:-1]  # exclude the just-saved user msg
        history_text = ""
        for m in prior[-10:]:
            history_text += f"\n{m['role'].upper()}: {m['content']}"
        if history_text:
            user_text = f"[Recent conversation:{history_text}]\n\nNEW MESSAGE: {user_text}"

        response = await chat_client.send_message(UserMessage(text=user_text))
        reply = (response or "").strip() or "Sorry, I couldn't generate a response."
    except Exception as e:
        logger.exception("LLM error: %s", e)
        # Fallback: if a tool ran, just echo its result
        if tool_result:
            reply = tool_result["result"]
        else:
            raise HTTPException(500, "AI service is unavailable right now. Please try again.")

    await save_message(conv["id"], user["id"], "assistant", reply)
    return ChatOut(conversation_id=conv["id"], reply=reply, tool_used=tool_name, sources=search_sources)


# ================= Conversations CRUD =================
@api.get("/conversations", response_model=List[ConversationOut])
async def list_conversations(user=Depends(current_user)):
    docs = await db.conversations.find(
        {"user_id": user["id"]}, {"_id": 0}
    ).sort("updated_at", -1).to_list(100)
    return [ConversationOut(id=d["id"], title=d["title"], updated_at=d["updated_at"]) for d in docs]


@api.get("/conversations/{conv_id}/messages", response_model=List[MessageOut])
async def get_messages(conv_id: str, user=Depends(current_user)):
    conv = await db.conversations.find_one({"id": conv_id, "user_id": user["id"]})
    if not conv:
        raise HTTPException(404, "Conversation not found")
    docs = await db.messages.find(
        {"conversation_id": conv_id, "user_id": user["id"]}, {"_id": 0}
    ).sort("created_at", 1).to_list(500)
    return [MessageOut(id=d["id"], role=d["role"], content=d["content"], created_at=d["created_at"]) for d in docs]


@api.delete("/conversations/{conv_id}")
async def delete_conversation(conv_id: str, user=Depends(current_user)):
    result = await db.conversations.delete_one({"id": conv_id, "user_id": user["id"]})
    if result.deleted_count == 0:
        raise HTTPException(404, "Conversation not found")
    await db.messages.delete_many({"conversation_id": conv_id, "user_id": user["id"]})
    return {"deleted": True}


# ================= Memory CRUD =================
@api.get("/memories", response_model=List[MemoryOut])
async def list_memories(user=Depends(current_user)):
    docs = await db.memories.find(
        {"user_id": user["id"]}, {"_id": 0}
    ).sort("created_at", -1).to_list(200)
    return [MemoryOut(id=d["id"], content=d["content"], created_at=d["created_at"]) for d in docs]


@api.post("/memories", response_model=MemoryOut)
async def add_memory(body: MemoryIn, user=Depends(current_user)):
    doc = {
        "id": str(uuid.uuid4()),
        "user_id": user["id"],
        "content": body.content.strip(),
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    await db.memories.insert_one(doc)
    return MemoryOut(id=doc["id"], content=doc["content"], created_at=doc["created_at"])


@api.delete("/memories/{mem_id}")
async def delete_memory(mem_id: str, user=Depends(current_user)):
    result = await db.memories.delete_one({"id": mem_id, "user_id": user["id"]})
    if result.deleted_count == 0:
        raise HTTPException(404, "Memory not found")
    return {"deleted": True}


@api.delete("/memories")
async def clear_memories(user=Depends(current_user)):
    r = await db.memories.delete_many({"user_id": user["id"]})
    return {"deleted": r.deleted_count}


# ================= STT =================
@api.post("/stt")
async def stt(file: UploadFile = File(...), language: str = Form("auto"), user=Depends(current_user)):
    audio = await file.read()
    if not audio:
        raise HTTPException(400, "Empty audio")
    if len(audio) > 25 * 1024 * 1024:
        raise HTTPException(413, "Audio too large (25MB max)")

    filename = file.filename or "recording.m4a"
    ext = os.path.splitext(filename)[1].lower().lstrip(".") or "m4a"
    if ext not in ["mp3", "mp4", "mpeg", "mpga", "m4a", "wav", "webm"]:
        ext = "m4a"

    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=f".{ext}") as tmp:
            tmp.write(audio)
            tmp_path = tmp.name

        stt_client = OpenAISpeechToText(api_key=EMERGENT_LLM_KEY)
        kwargs = {"model": "whisper-1", "response_format": "json"}
        if language in ("en", "hi", "te"):
            kwargs["language"] = language
        result = await stt_client.transcribe(file=tmp_path, **kwargs)
        text = getattr(result, "text", None) or (result.get("text") if isinstance(result, dict) else None) or ""
        return {"text": text.strip()}
    except Exception as e:
        logger.exception("STT error: %s", e)
        raise HTTPException(502, "Speech recognition failed")
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except Exception:
                pass


# ================= TTS =================
@api.post("/tts")
async def tts(body: TTSIn, user=Depends(current_user)):
    try:
        tts_client = OpenAITextToSpeech(api_key=EMERGENT_LLM_KEY)
        audio_bytes = await tts_client.generate_speech(
            text=body.text, model="tts-1", voice="nova", response_format="mp3"
        )
        return StreamingResponse(io.BytesIO(audio_bytes), media_type="audio/mpeg")
    except Exception as e:
        logger.exception("TTS error: %s", e)
        raise HTTPException(502, "TTS failed")


# ================= Health =================
@api.get("/")
async def root():
    return {"service": "Paru", "status": "online"}


app.include_router(api)

app.add_middleware(
    CORSMiddleware,
    allow_credentials=True,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("shutdown")
async def _shutdown():
    client.close()
