import { useEffect, useRef, useState, useCallback } from 'react';
import { Platform } from 'react-native';

/**
 * Local, on-device "Hey Paru" wake-word detection.
 *
 * Uses the browser Web Speech API (SpeechRecognition). This runs locally in the
 * browser — no audio is uploaded anywhere for wake detection. Only the user's
 * actual command (recorded separately via the mic) is sent for AI processing.
 *
 * Availability:
 *  - Web (Chrome / Edge / most Chromium browsers): supported.
 *  - Safari: partial / may be unavailable.
 *  - Native mobile (Expo Go): true always-on background wake detection is NOT
 *    available; `supported` is false and the UI communicates this clearly.
 */

// Fuzzy phrases to catch mis-hearings of "hey paru"
const WAKE_PATTERNS = [
  'hey paru', 'hey paaru', 'hey pary', 'hey parru', 'hey baru', 'hey paroo',
  'hey pauru', 'he paru', 'hi paru', 'hey per', 'hey pyaru', 'paaru', 'hey pa ru',
];

function matchesWake(transcript: string): boolean {
  const t = transcript.toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return false;
  for (const p of WAKE_PATTERNS) {
    if (t.includes(p)) return true;
  }
  // also accept "hey" + "paru"-ish token adjacency
  if (/\bhey\b/.test(t) && /\bpa\w{0,3}ru?\b/.test(t)) return true;
  return false;
}

type WakeState = {
  supported: boolean;
  listening: boolean;
  error: string | null;
};

export function useWakeWord(enabled: boolean, onWake: () => void, paused: boolean) {
  const [state, setState] = useState<WakeState>({
    supported: false,
    listening: false,
    error: null,
  });
  const recogRef = useRef<any>(null);
  const enabledRef = useRef(enabled);
  const pausedRef = useRef(paused);
  const onWakeRef = useRef(onWake);
  const shouldRunRef = useRef(false);
  const restartTimer = useRef<any>(null);

  useEffect(() => { enabledRef.current = enabled; }, [enabled]);
  useEffect(() => { pausedRef.current = paused; }, [paused]);
  useEffect(() => { onWakeRef.current = onWake; }, [onWake]);

  const getSR = () => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return null;
    return (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition || null;
  };

  const stop = useCallback(() => {
    shouldRunRef.current = false;
    if (restartTimer.current) { clearTimeout(restartTimer.current); restartTimer.current = null; }
    try { recogRef.current?.stop(); } catch {}
    setState(s => ({ ...s, listening: false }));
  }, []);

  const start = useCallback(() => {
    const SR = getSR();
    if (!SR) return;
    if (recogRef.current) {
      try { recogRef.current.abort(); } catch {}
      recogRef.current = null;
    }
    const recog = new SR();
    recog.continuous = true;
    recog.interimResults = true;
    recog.lang = 'en-US';
    recog.maxAlternatives = 3;

    recog.onresult = (e: any) => {
      if (pausedRef.current) return;
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        for (let j = 0; j < res.length; j++) {
          const transcript = res[j].transcript as string;
          if (matchesWake(transcript)) {
            // Fire once, then briefly stop to hand off mic to command recorder
            shouldRunRef.current = false;
            try { recog.stop(); } catch {}
            onWakeRef.current();
            return;
          }
        }
      }
    };

    recog.onerror = (e: any) => {
      const err = e?.error || 'unknown';
      if (err === 'not-allowed' || err === 'service-not-allowed') {
        shouldRunRef.current = false;
        setState(s => ({ ...s, listening: false, error: 'Microphone permission denied' }));
      }
      // no-speech / aborted / network are benign — onend will auto-restart
    };

    recog.onend = () => {
      setState(s => ({ ...s, listening: false }));
      // Auto-restart while the feature is on (Web SpeechRecognition stops periodically)
      if (shouldRunRef.current && enabledRef.current) {
        restartTimer.current = setTimeout(() => {
          if (shouldRunRef.current && enabledRef.current) {
            try { recog.start(); setState(s => ({ ...s, listening: true })); } catch {}
          }
        }, 400);
      }
    };

    recogRef.current = recog;
    shouldRunRef.current = true;
    try {
      recog.start();
      setState(s => ({ ...s, listening: true, error: null }));
    } catch {
      // start() can throw if already started; ignore
    }
  }, []);

  // Detect support on mount
  useEffect(() => {
    setState(s => ({ ...s, supported: !!getSR() }));
  }, []);

  // Manage lifecycle based on enabled + paused
  useEffect(() => {
    const SR = getSR();
    if (!SR) return;
    if (enabled && !paused) {
      start();
    } else {
      stop();
    }
    return () => { stop(); };
  }, [enabled, paused, start, stop]);

  return state;
}
