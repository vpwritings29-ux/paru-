# Paru — Personal AI Assistant (PRD)

## Overview
Paru is an India-focused personal AI assistant mobile app (Expo React Native) that supports English, Hindi, and Telugu. It provides text + voice chat, persistent conversation history, and explicit long-term memory.

## Features
- **Auth**: JWT-based email/password signup + signin (bcrypt hashed).
- **AI Chat**: Gemini 3 Flash via Emergent Universal LLM Key, multi-turn context, warm friendly persona.
- **Voice input**: Mic recording (expo-audio) → OpenAI Whisper-1 STT (auto/en/hi/te).
- **Voice output**: OpenAI TTS `tts-1` with **nova** female voice.
- **Smart tools** (auto-detected from message):
  - Weather via Open-Meteo (any city worldwide)
  - Calculator (safe arithmetic eval)
  - Date/Time (IST default, any timezone)
  - Personal memory ("remember that…", "forget that…", "forget everything")
- **Persistence**: MongoDB — users, conversations, messages, memories.
- **UI**: Dark obsidian + electric-jade (#00FFA3) theme; drawer navigation with Conversations / Memory / Settings.
- **Language selector**: Auto / English / Hindi / Telugu.
- **Status pill**: SYSTEM ONLINE / LISTENING / THINKING / SPEAKING with subtle pulse.

## Backend endpoints (`/api` prefix)
- `POST /auth/signup`, `POST /auth/signin`, `GET /auth/me`
- `POST /chat` — main chat with tool auto-invocation
- `GET /conversations`, `GET /conversations/:id/messages`, `DELETE /conversations/:id`
- `GET /memories`, `POST /memories`, `DELETE /memories/:id`, `DELETE /memories`
- `POST /stt` (multipart audio), `POST /tts` (JSON, returns MP3)

## Tech Stack
- Backend: FastAPI, Motor (MongoDB), emergentintegrations (LLM+STT+TTS), bcrypt+PyJWT, Open-Meteo, pytz.
- Frontend: Expo SDK 54, expo-router, expo-audio, expo-image, expo-linear-gradient, @expo/vector-icons.

## Wake Word — "Hey Paru" (added)
- Local on-device wake detection via browser Web Speech API (`SpeechRecognition`). No audio uploaded for detection — only the actual command (via mic → Whisper) is sent.
- Flow: "Hey Paru" → visual LISTENING indicator + spoken "Yes? I'm here." → auto-starts command recording → normal AI response.
- Setting: Wake Word ON/OFF in Settings (default OFF). Manual mic button always works too.
- Fuzzy matcher tolerates mis-hearings (hey paru / hey paaru / etc.).
- Limitation: always-on background wake detection is unavailable on native Expo Go; Settings clearly states this and the toggle is disabled on unsupported devices. Mic permission requested only when needed.

## Live Web Search — Serper (added)
- Provider: Serper (google.serper.dev) `/search` + `/news`. Key stored server-side as `SERPER_API_KEY` (currently empty placeholder — user will add it).
- Auto-detection: backend heuristic (`needs_web_search`) triggers on fresh-info intent (news, latest, prices, "today", years 2024+, current officials, scores, etc.). News-style queries use `/news`, else `/search`.
- Results fed to Gemini as numbered context with instruction to cite `[1][2]` and to NOT claim it searched if results are empty.
- Frontend: `SEARCHING` status pill + clickable source chips under the assistant bubble.
- Graceful degradation: with no key, search is skipped and Paru answers from general knowledge without falsely claiming a search (verified).
- TO ACTIVATE: get a key at serper.dev/api-key → set `SERPER_API_KEY` in backend/.env → restart backend.

## Env
- `MONGO_URL`, `DB_NAME`, `EMERGENT_LLM_KEY`, `JWT_SECRET` (backend)
- `EXPO_PUBLIC_BACKEND_URL` (frontend)
