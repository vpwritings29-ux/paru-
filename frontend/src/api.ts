import AsyncStorage from '@react-native-async-storage/async-storage';

const BASE = process.env.EXPO_PUBLIC_BACKEND_URL || '';

export type User = { id: string; email: string; name: string };
export type Conversation = { id: string; title: string; updated_at: string };
export type Source = { title: string; link: string; source?: string; date?: string };
export type Message = { id: string; role: 'user' | 'assistant'; content: string; created_at: string; sources?: Source[] };
export type Memory = { id: string; content: string; created_at: string };

const TOKEN_KEY = 'paru_token';
const USER_KEY = 'paru_user';
const LANG_KEY = 'paru_lang';
const VOICE_KEY = 'paru_voice_on';
const WAKE_KEY = 'paru_wake_on';

export async function getToken() {
  return AsyncStorage.getItem(TOKEN_KEY);
}
export async function setToken(t: string | null) {
  if (t) await AsyncStorage.setItem(TOKEN_KEY, t);
  else await AsyncStorage.removeItem(TOKEN_KEY);
}
export async function getUser(): Promise<User | null> {
  const s = await AsyncStorage.getItem(USER_KEY);
  return s ? JSON.parse(s) : null;
}
export async function setUser(u: User | null) {
  if (u) await AsyncStorage.setItem(USER_KEY, JSON.stringify(u));
  else await AsyncStorage.removeItem(USER_KEY);
}
export async function getLanguage(): Promise<string> {
  return (await AsyncStorage.getItem(LANG_KEY)) || 'auto';
}
export async function setLanguage(l: string) {
  await AsyncStorage.setItem(LANG_KEY, l);
}
export async function getVoiceOn(): Promise<boolean> {
  const v = await AsyncStorage.getItem(VOICE_KEY);
  return v === null ? true : v === '1';
}
export async function setVoiceOn(on: boolean) {
  await AsyncStorage.setItem(VOICE_KEY, on ? '1' : '0');
}
export async function getWakeOn(): Promise<boolean> {
  const v = await AsyncStorage.getItem(WAKE_KEY);
  return v === '1'; // default OFF
}
export async function setWakeOn(on: boolean) {
  await AsyncStorage.setItem(WAKE_KEY, on ? '1' : '0');
}

async function req<T>(path: string, opts: RequestInit = {}, auth = true): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(opts.headers as any) };
  if (auth) {
    const t = await getToken();
    if (t) headers.Authorization = `Bearer ${t}`;
  }
  const res = await fetch(`${BASE}/api${path}`, { ...opts, headers });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(err || `HTTP ${res.status}`);
  }
  return res.json();
}

export const api = {
  signup: (email: string, password: string, name: string) =>
    req<{ token: string; user: User }>('/auth/signup', { method: 'POST', body: JSON.stringify({ email, password, name }) }, false),
  signin: (email: string, password: string) =>
    req<{ token: string; user: User }>('/auth/signin', { method: 'POST', body: JSON.stringify({ email, password }) }, false),
  me: () => req<User>('/auth/me'),
  chat: (message: string, conversation_id: string | null, language: string) =>
    req<{ conversation_id: string; reply: string; tool_used: string | null; sources: Source[] | null }>('/chat', {
      method: 'POST',
      body: JSON.stringify({ message, conversation_id, language }),
    }),
  listConversations: () => req<Conversation[]>('/conversations'),
  getMessages: (id: string) => req<Message[]>(`/conversations/${id}/messages`),
  deleteConversation: (id: string) => req<{ deleted: boolean }>(`/conversations/${id}`, { method: 'DELETE' }),
  listMemories: () => req<Memory[]>('/memories'),
  addMemory: (content: string) => req<Memory>('/memories', { method: 'POST', body: JSON.stringify({ content }) }),
  deleteMemory: (id: string) => req<{ deleted: boolean }>(`/memories/${id}`, { method: 'DELETE' }),
  clearMemories: () => req<{ deleted: number }>('/memories', { method: 'DELETE' }),
  async stt(uri: string, mime: string, language: string): Promise<{ text: string }> {
    const form = new FormData();
    // @ts-ignore RN FormData accepts this
    form.append('file', { uri, name: 'recording.m4a', type: mime });
    form.append('language', language);
    const t = await getToken();
    const res = await fetch(`${BASE}/api/stt`, { method: 'POST', body: form as any, headers: { Authorization: `Bearer ${t}` } });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  },
  ttsUrl: (text: string, language: string, token: string) => `${BASE}/api/tts`,
  async ttsBlob(text: string, language: string): Promise<string> {
    const t = await getToken();
    const res = await fetch(`${BASE}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t}` },
      body: JSON.stringify({ text, language }),
    });
    if (!res.ok) throw new Error(await res.text());
    const blob = await res.blob();
    return URL.createObjectURL(blob);
  },
};
