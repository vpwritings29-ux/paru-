import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, TextInput, Pressable, StyleSheet, KeyboardAvoidingView, Platform,
  ScrollView, ActivityIndicator, FlatList, Modal, Animated, Easing,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Image } from 'expo-image';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import {
  AudioModule, RecordingPresets, setAudioModeAsync,
  useAudioRecorder, useAudioRecorderState, useAudioPlayer,
} from 'expo-audio';
import {
  api, getToken, setToken, setUser, getUser, getLanguage, setLanguage,
  getVoiceOn, setVoiceOn, getWakeOn, setWakeOn, Conversation, Message, Memory, User,
} from '@/src/api';
import { theme } from '@/src/theme';
import { useWakeWord } from '@/src/hooks/useWakeWord';

const LANGS = [
  { code: 'auto', label: 'Auto' },
  { code: 'en', label: 'English' },
  { code: 'hi', label: 'हिंदी' },
  { code: 'te', label: 'తెలుగు' },
];

type Status = 'idle' | 'listening' | 'thinking' | 'speaking';

export default function ChatScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const [user, setUserState] = useState<User | null>(null);
  const [convId, setConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [status, setStatus] = useState<Status>('idle');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [screen, setScreen] = useState<'chat' | 'memory' | 'settings'>('chat');
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [memories, setMemories] = useState<Memory[]>([]);
  const [language, setLanguageState] = useState('auto');
  const [voiceOn, setVoiceOnState] = useState(true);
  const [wakeOn, setWakeOnState] = useState(false);
  const [toolChip, setToolChip] = useState<string | null>(null);
  const [wakeActivated, setWakeActivated] = useState(false);

  const scrollRef = useRef<ScrollView>(null);
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const recorderState = useAudioRecorderState(recorder);
  const [ttsUri, setTtsUri] = useState<string | null>(null);
  const player = useAudioPlayer(ttsUri ?? undefined);
  const pulseAnim = useRef(new Animated.Value(1)).current;

  // Auth guard + load
  useEffect(() => {
    (async () => {
      const t = await getToken();
      if (!t) return router.replace('/auth');
      try {
        const me = await api.me();
        setUserState(me);
      } catch { router.replace('/auth'); return; }
      setLanguageState(await getLanguage());
      setVoiceOnState(await getVoiceOn());
      setWakeOnState(await getWakeOn());
      loadConversations();
      loadMemories();
    })();
  }, []);

  // Status pulse animation
  useEffect(() => {
    if (status === 'idle') { pulseAnim.setValue(1); return; }
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulseAnim, { toValue: 1.15, duration: 700, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      Animated.timing(pulseAnim, { toValue: 1, duration: 700, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [status]);

  // Play TTS when uri ready
  useEffect(() => {
    if (ttsUri && voiceOn) {
      try {
        player.play();
        setStatus('speaking');
        const t = setTimeout(() => setStatus('idle'), 500);
        return () => clearTimeout(t);
      } catch {}
    }
  }, [ttsUri]);

  const loadConversations = async () => {
    try { setConversations(await api.listConversations()); } catch {}
  };
  const loadMemories = async () => {
    try { setMemories(await api.listMemories()); } catch {}
  };

  const openConversation = async (id: string) => {
    setDrawerOpen(false);
    setScreen('chat');
    setStatus('thinking');
    try {
      const msgs = await api.getMessages(id);
      setMessages(msgs);
      setConvId(id);
    } catch {} finally { setStatus('idle'); }
  };

  const newConversation = () => {
    setConvId(null);
    setMessages([]);
    setScreen('chat');
    setDrawerOpen(false);
  };

  const deleteConv = async (id: string) => {
    try { await api.deleteConversation(id); } catch {}
    if (convId === id) newConversation();
    loadConversations();
  };

  const sendMessage = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || status !== 'idle') return;
    setInput('');
    const tempUserMsg: Message = { id: 'tmp-' + Date.now(), role: 'user', content: trimmed, created_at: new Date().toISOString() };
    setMessages(prev => [...prev, tempUserMsg]);
    setStatus('thinking');
    setToolChip(null);
    try {
      const res = await api.chat(trimmed, convId, language);
      setConvId(res.conversation_id);
      const assistantMsg: Message = { id: 'r-' + Date.now(), role: 'assistant', content: res.reply, created_at: new Date().toISOString() };
      setMessages(prev => [...prev, assistantMsg]);
      if (res.tool_used) setToolChip(res.tool_used.toUpperCase());
      loadConversations();
      if (res.tool_used === 'memory') loadMemories();
      // TTS
      if (voiceOn) {
        setStatus('speaking');
        try {
          const uri = await api.ttsBlob(res.reply.slice(0, 1000), language === 'auto' ? 'en' : language);
          setTtsUri(uri);
        } catch { setStatus('idle'); }
      } else {
        setStatus('idle');
      }
    } catch (e: any) {
      setMessages(prev => [...prev, { id: 'e-' + Date.now(), role: 'assistant', content: 'Sorry, I ran into an error. Please try again.', created_at: new Date().toISOString() }]);
      setStatus('idle');
    }
  };

  const ensureMicPermission = async (): Promise<boolean> => {
    try {
      const perm = await AudioModule.getRecordingPermissionsAsync();
      if (perm.granted) {
        await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
        return true;
      }
      if (!perm.canAskAgain) return false;
      const req = await AudioModule.requestRecordingPermissionsAsync();
      if (req.granted) {
        await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
        return true;
      }
      return false;
    } catch {
      // On web, expo-audio permission API may behave differently; try to proceed
      try { await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true }); } catch {}
      return true;
    }
  };

  const startRecording = async () => {
    const ok = await ensureMicPermission();
    if (!ok) {
      setMessages(prev => [...prev, { id: 'perm-' + Date.now(), role: 'assistant', content: 'I need microphone access to hear you. Please enable it in your settings.', created_at: new Date().toISOString() }]);
      return;
    }
    try {
      setStatus('listening');
      await recorder.prepareToRecordAsync();
      recorder.record();
    } catch {
      setStatus('idle');
    }
  };

  const stopRecordingAndSend = async () => {
    try {
      await recorder.stop();
      const uri = recorder.uri;
      setStatus('thinking');
      if (uri) {
        try {
          const r = await api.stt(uri, 'audio/m4a', language === 'auto' ? 'auto' : language);
          if (r.text) await sendMessage(r.text);
          else setStatus('idle');
        } catch {
          setStatus('idle');
        }
      } else setStatus('idle');
    } catch {
      setStatus('idle');
    }
  };

  const toggleMic = async () => {
    if (recorderState.isRecording) return stopRecordingAndSend();
    return startRecording();
  };

  // ---- Wake word: "Hey Paru" ----
  const handleWake = useCallback(async () => {
    if (status !== 'idle' || recorderState.isRecording) return;
    setWakeActivated(true);
    const greet = "Yes? I'm here.";
    setMessages(prev => [...prev, { id: 'wake-' + Date.now(), role: 'assistant', content: greet, created_at: new Date().toISOString() }]);
    let greetMs = 300;
    if (voiceOn) {
      setStatus('speaking');
      try {
        const uri = await api.ttsBlob(greet, 'en');
        setTtsUri(uri);
        greetMs = 1300;
      } catch {
        setStatus('idle');
      }
    }
    // After acknowledging, begin listening for the actual command
    setTimeout(async () => {
      setWakeActivated(false);
      await startRecording();
    }, greetMs);
  }, [status, voiceOn, recorderState.isRecording]);

  // Pause wake detection while Paru is busy (listening/thinking/speaking), drawer open, or off chat screen
  const wakePaused = status !== 'idle' || recorderState.isRecording || drawerOpen || screen !== 'chat' || wakeActivated;
  const wake = useWakeWord(wakeOn, handleWake, wakePaused);


  const stopSpeaking = () => {
    try { player.pause(); } catch {}
    setStatus('idle');
  };

  const signOut = async () => {
    await setToken(null);
    await setUser(null);
    router.replace('/auth');
  };

  const statusLabel = () => {
    if (status === 'listening') return 'LISTENING';
    if (status === 'thinking') return 'THINKING';
    if (status === 'speaking') return 'SPEAKING';
    if (wakeOn && wake.supported && wake.listening) return 'SAY “HEY PARU”';
    return 'SYSTEM ONLINE';
  };

  const statusColor = status === 'idle'
    ? (wakeOn && wake.supported && wake.listening ? '#00FFA3' : theme.color.brand)
    : status === 'listening' ? '#FF453A'
    : status === 'thinking' ? theme.color.warning
    : theme.color.brand;

  useEffect(() => {
    setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 100);
  }, [messages]);

  return (
    <View style={styles.root}>
      {/* Background */}
      <Image
        source={{ uri: 'https://images.unsplash.com/photo-1649861742672-20152f77c1f5?crop=entropy&cs=srgb&fm=jpg&ixid=M3w4NTYxODl8MHwxfHNlYXJjaHwzfHxkYXJrJTIwYWJzdHJhY3QlMjB0ZWNobm9sb2d5JTIwZ3JhZGllbnQlMjBiYWNrZ3JvdW5kfGVufDB8fHx8MTc4NDM1MjQ0N3ww&ixlib=rb-4.1.0&q=85' }}
        style={StyleSheet.absoluteFillObject}
        contentFit="cover"
      />
      <LinearGradient
        colors={['rgba(5,5,6,0.85)', 'rgba(5,5,6,0.92)', 'rgba(5,5,6,0.98)']}
        style={StyleSheet.absoluteFillObject}
      />

      <SafeAreaView style={{ flex: 1 }} edges={['top', 'bottom']}>
        {/* Header */}
        <View style={styles.header}>
          <Pressable testID="drawer-toggle" onPress={() => setDrawerOpen(true)} style={styles.iconBtn} hitSlop={10}>
            <Ionicons name="menu" size={22} color={theme.color.onSurface} />
          </Pressable>
          <View style={styles.headerCenter}>
            <View style={styles.dot} />
            <Text style={styles.headerTitle}>PARU</Text>
            {wakeOn && wake.supported && wake.listening && status === 'idle' && (
              <Ionicons name="radio-outline" size={16} color={theme.color.brand} testID="wake-indicator" style={{ marginLeft: 4 }} />
            )}
          </View>
          <Pressable testID="new-chat-header" onPress={newConversation} style={styles.iconBtn} hitSlop={10}>
            <Ionicons name="add" size={22} color={theme.color.onSurface} />
          </Pressable>
        </View>

        {screen === 'chat' && (
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            style={{ flex: 1 }}
            keyboardVerticalOffset={0}
          >
            <ScrollView
              ref={scrollRef}
              contentContainerStyle={styles.chatArea}
              keyboardShouldPersistTaps="handled"
              onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: true })}
            >
              {messages.length === 0 && (
                <View style={styles.emptyWrap} testID="chat-empty">
                  <View style={styles.logoBig}>
                    <View style={styles.logoBigInner} />
                  </View>
                  <Text style={styles.emptyTitle}>How can I help?</Text>
                  <Text style={styles.emptySub}>
                    Ask me anything. Try "weather in Hyderabad", "what is 125 × 48", or "remember that I love filter coffee".
                  </Text>
                </View>
              )}

              {messages.map(m => (
                <View
                  key={m.id}
                  style={[styles.bubbleRow, m.role === 'user' ? styles.rowRight : styles.rowLeft]}
                >
                  <View style={[
                    styles.bubble,
                    m.role === 'user' ? styles.userBubble : styles.aiBubble,
                  ]}>
                    <Text style={m.role === 'user' ? styles.userText : styles.aiText} testID={`msg-${m.role}`}>
                      {m.content}
                    </Text>
                  </View>
                </View>
              ))}
            </ScrollView>

            {/* Status pill */}
            <View style={styles.statusWrap} pointerEvents="box-none">
              <Animated.View style={[styles.statusPill, { transform: [{ scale: pulseAnim }], borderColor: statusColor }]}>
                <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
                <Text style={[styles.statusText, { color: statusColor }]} testID="status-pill">{statusLabel()}</Text>
                {status === 'speaking' && (
                  <Pressable onPress={stopSpeaking} testID="stop-speaking" hitSlop={10} style={{ marginLeft: 8 }}>
                    <Ionicons name="stop-circle" size={16} color={theme.color.brand} />
                  </Pressable>
                )}
                {toolChip && status === 'idle' && (
                  <Text style={styles.toolChipText}> · {toolChip}</Text>
                )}
              </Animated.View>
            </View>

            {/* Input dock */}
            <View style={styles.dock}>
              <View style={styles.inputBar}>
                <TextInput
                  testID="chat-input"
                  value={input}
                  onChangeText={setInput}
                  placeholder="Ask Paru anything…"
                  placeholderTextColor={theme.color.onSurfaceTertiary}
                  style={styles.input}
                  multiline
                  onSubmitEditing={() => sendMessage(input)}
                  editable={status === 'idle'}
                />
              </View>
              <Pressable
                testID="mic-button"
                onPress={toggleMic}
                style={[styles.micBtn, recorderState.isRecording && styles.micActive]}
                disabled={status === 'thinking' || status === 'speaking'}
              >
                <Ionicons
                  name={recorderState.isRecording ? 'stop' : 'mic'}
                  size={22}
                  color={recorderState.isRecording ? '#fff' : theme.color.brand}
                />
              </Pressable>
              <Pressable
                testID="send-button"
                onPress={() => sendMessage(input)}
                style={[styles.sendBtn, (!input.trim() || status !== 'idle') && styles.sendBtnDisabled]}
                disabled={!input.trim() || status !== 'idle'}
              >
                <Ionicons name="arrow-up" size={20} color={theme.color.onBrandPrimary} />
              </Pressable>
            </View>
          </KeyboardAvoidingView>
        )}

        {screen === 'memory' && (
          <MemoryView memories={memories} onDelete={async (id) => { await api.deleteMemory(id); loadMemories(); }} onClear={async () => { await api.clearMemories(); loadMemories(); }} />
        )}

        {screen === 'settings' && (
          <SettingsView
            user={user}
            language={language}
            voiceOn={voiceOn}
            wakeOn={wakeOn}
            wakeSupported={wake.supported}
            onLang={async (l) => { await setLanguage(l); setLanguageState(l); }}
            onVoice={async (v) => { await setVoiceOn(v); setVoiceOnState(v); }}
            onWake={async (v) => { await setWakeOn(v); setWakeOnState(v); }}
            onSignOut={signOut}
          />
        )}
      </SafeAreaView>

      {/* Drawer */}
      <Modal visible={drawerOpen} animationType="fade" transparent onRequestClose={() => setDrawerOpen(false)}>
        <Pressable style={styles.drawerBackdrop} onPress={() => setDrawerOpen(false)}>
          <Pressable style={[styles.drawer, { paddingTop: insets.top + 16 }]} onPress={() => {}}>
            <View style={styles.drawerHeader}>
              <View style={styles.dot} />
              <View style={{ flex: 1 }}>
                <Text style={styles.drawerBrand}>PARU</Text>
                <Text style={styles.drawerUser} testID="drawer-user">{user?.name || ''}</Text>
              </View>
            </View>

            <Pressable style={styles.drawerAction} onPress={newConversation} testID="new-conversation">
              <Ionicons name="add-circle-outline" size={20} color={theme.color.brand} />
              <Text style={styles.drawerActionText}>New conversation</Text>
            </Pressable>

            <Text style={styles.drawerSection}>Conversations</Text>
            <FlatList
              data={conversations}
              keyExtractor={c => c.id}
              style={{ maxHeight: 260 }}
              ListEmptyComponent={<Text style={styles.emptyList}>No conversations yet</Text>}
              renderItem={({ item }) => (
                <View style={styles.convRow}>
                  <Pressable style={{ flex: 1 }} onPress={() => openConversation(item.id)} testID={`conv-${item.id}`}>
                    <Text style={styles.convTitle} numberOfLines={1}>{item.title}</Text>
                  </Pressable>
                  <Pressable onPress={() => deleteConv(item.id)} hitSlop={10} testID={`del-conv-${item.id}`}>
                    <Ionicons name="trash-outline" size={16} color={theme.color.onSurfaceSecondary} />
                  </Pressable>
                </View>
              )}
            />

            <View style={styles.drawerFooter}>
              <Pressable style={styles.drawerAction} onPress={() => { setScreen('memory'); setDrawerOpen(false); loadMemories(); }} testID="nav-memory">
                <Ionicons name="bookmark-outline" size={20} color={theme.color.onSurface} />
                <Text style={styles.drawerActionText}>Memories</Text>
              </Pressable>
              <Pressable style={styles.drawerAction} onPress={() => { setScreen('settings'); setDrawerOpen(false); }} testID="nav-settings">
                <Ionicons name="settings-outline" size={20} color={theme.color.onSurface} />
                <Text style={styles.drawerActionText}>Settings</Text>
              </Pressable>
              <Pressable style={styles.drawerAction} onPress={signOut} testID="sign-out">
                <Ionicons name="log-out-outline" size={20} color={theme.color.error} />
                <Text style={[styles.drawerActionText, { color: theme.color.error }]}>Sign out</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

function MemoryView({ memories, onDelete, onClear }: { memories: Memory[]; onDelete: (id: string) => void; onClear: () => void }) {
  return (
    <View style={{ flex: 1, padding: theme.spacing.lg }}>
      <View style={styles.subHeader}>
        <Text style={styles.subTitle}>Memory Vault</Text>
        {memories.length > 0 && (
          <Pressable onPress={onClear} testID="clear-memories">
            <Text style={{ color: theme.color.error, fontSize: 13 }}>Clear all</Text>
          </Pressable>
        )}
      </View>
      <Text style={styles.subDesc}>Things you've asked Paru to remember.</Text>
      <FlatList
        data={memories}
        keyExtractor={m => m.id}
        contentContainerStyle={{ paddingTop: theme.spacing.md, paddingBottom: 40 }}
        ListEmptyComponent={<Text style={styles.emptyList}>No memories formed yet. Say "Paru, remember that…"</Text>}
        renderItem={({ item }) => (
          <View style={styles.memCard}>
            <Text style={styles.memText}>{item.content}</Text>
            <Pressable onPress={() => onDelete(item.id)} hitSlop={10} testID={`del-mem-${item.id}`}>
              <Ionicons name="close-circle" size={20} color={theme.color.onSurfaceSecondary} />
            </Pressable>
          </View>
        )}
      />
    </View>
  );
}

function SettingsView({ user, language, voiceOn, wakeOn, wakeSupported, onLang, onVoice, onWake, onSignOut }: {
  user: User | null; language: string; voiceOn: boolean; wakeOn: boolean; wakeSupported: boolean;
  onLang: (l: string) => void; onVoice: (v: boolean) => void; onWake: (v: boolean) => void; onSignOut: () => void;
}) {
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: theme.spacing.lg, paddingBottom: 40 }}>
      <Text style={styles.subTitle}>Settings</Text>
      <View style={styles.settingsCard}>
        <Text style={styles.settingLabel}>Signed in as</Text>
        <Text style={styles.settingValue}>{user?.name}</Text>
        <Text style={styles.settingSub}>{user?.email}</Text>
      </View>

      <Text style={styles.settingsSection}>Language</Text>
      <View style={styles.langRow}>
        {LANGS.map(l => (
          <Pressable
            key={l.code}
            testID={`lang-${l.code}`}
            style={[styles.langChip, language === l.code && styles.langChipActive]}
            onPress={() => onLang(l.code)}
          >
            <Text style={[styles.langChipText, language === l.code && styles.langChipTextActive]}>{l.label}</Text>
          </Pressable>
        ))}
      </View>

      <Text style={styles.settingsSection}>Voice output</Text>
      <View style={styles.settingRow}>
        <Text style={styles.settingLabel}>Speak replies aloud</Text>
        <Pressable
          testID="voice-toggle"
          onPress={() => onVoice(!voiceOn)}
          style={[styles.toggle, voiceOn && styles.toggleOn]}
        >
          <View style={[styles.toggleDot, voiceOn && styles.toggleDotOn]} />
        </Pressable>
      </View>

      <Text style={styles.settingsSection}>Wake word</Text>
      <View style={styles.settingRow}>
        <View style={{ flex: 1, paddingRight: 12 }}>
          <Text style={styles.settingLabel}>Say "Hey Paru" to activate</Text>
          <Text style={styles.settingSub}>
            {wakeSupported
              ? 'Listens locally on your device for the phrase "Hey Paru". Nothing is recorded or uploaded until you speak a command.'
              : 'Not available on this device. Always-on wake detection needs a supported browser (Chrome/Edge). Use the mic button instead.'}
          </Text>
        </View>
        <Pressable
          testID="wake-toggle"
          disabled={!wakeSupported}
          onPress={() => onWake(!wakeOn)}
          style={[styles.toggle, wakeOn && styles.toggleOn, !wakeSupported && { opacity: 0.4 }]}
        >
          <View style={[styles.toggleDot, wakeOn && styles.toggleDotOn]} />
        </Pressable>
      </View>
      <Text style={styles.wakeHint}>
        {wakeSupported
          ? 'Tip: You can always tap the mic button too — both work.'
          : 'On phones, tap the mic button and speak — voice input works the same.'}
      </Text>

      <Pressable style={[styles.signOutBtn]} onPress={onSignOut} testID="settings-sign-out">
        <Ionicons name="log-out-outline" size={18} color={theme.color.error} />
        <Text style={{ color: theme.color.error, fontWeight: '600' }}>Sign out</Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.color.surface },
  header: {
    flexDirection: 'row', alignItems: 'center', paddingHorizontal: theme.spacing.lg,
    paddingVertical: theme.spacing.md, gap: theme.spacing.md,
  },
  iconBtn: { width: 40, height: 40, borderRadius: 20, borderWidth: 1, borderColor: theme.color.border, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(18,18,20,0.7)' },
  headerCenter: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  headerTitle: { color: theme.color.onSurface, fontSize: 18, fontWeight: '700', letterSpacing: 4 },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: theme.color.brand, shadowColor: theme.color.brand, shadowOpacity: 0.8, shadowRadius: 8 },

  chatArea: { padding: theme.spacing.lg, paddingBottom: 90, flexGrow: 1 },
  emptyWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingTop: 40, gap: theme.spacing.md },
  logoBig: {
    width: 90, height: 90, borderRadius: 45, backgroundColor: theme.color.brandTertiary,
    borderWidth: 1, borderColor: theme.color.brand, alignItems: 'center', justifyContent: 'center',
    shadowColor: theme.color.brand, shadowOpacity: 0.6, shadowRadius: 30,
  },
  logoBigInner: { width: 32, height: 32, borderRadius: 16, backgroundColor: theme.color.brand },
  emptyTitle: { color: theme.color.onSurface, fontSize: 22, fontWeight: '600', marginTop: theme.spacing.lg },
  emptySub: { color: theme.color.onSurfaceSecondary, fontSize: 14, textAlign: 'center', paddingHorizontal: theme.spacing.xl, lineHeight: 20 },

  bubbleRow: { marginVertical: 4, flexDirection: 'row' },
  rowLeft: { justifyContent: 'flex-start' },
  rowRight: { justifyContent: 'flex-end' },
  bubble: { maxWidth: '85%', borderRadius: theme.radius.lg, paddingVertical: 10, paddingHorizontal: 14 },
  aiBubble: { backgroundColor: 'rgba(18,18,20,0.9)', borderWidth: 1, borderColor: theme.color.border, borderTopLeftRadius: 4 },
  userBubble: { backgroundColor: 'transparent', borderWidth: 1, borderColor: theme.color.borderStrong, borderTopRightRadius: 4 },
  aiText: { color: theme.color.onSurface, fontSize: 15, lineHeight: 21 },
  userText: { color: theme.color.onSurface, fontSize: 15, lineHeight: 21 },

  statusWrap: { position: 'absolute', bottom: 92, left: 0, right: 0, alignItems: 'center' },
  statusPill: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingHorizontal: 14, paddingVertical: 6, borderRadius: theme.radius.pill,
    borderWidth: 1, backgroundColor: 'rgba(5,5,6,0.9)',
  },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  statusText: { fontSize: 11, fontWeight: '700', letterSpacing: 2 },
  toolChipText: { color: theme.color.onSurfaceSecondary, fontSize: 10, fontWeight: '600', letterSpacing: 1 },

  dock: {
    flexDirection: 'row', alignItems: 'flex-end', gap: theme.spacing.sm,
    paddingHorizontal: theme.spacing.lg, paddingVertical: theme.spacing.md,
    backgroundColor: 'rgba(5,5,6,0.9)', borderTopWidth: 1, borderColor: theme.color.border,
  },
  inputBar: {
    flex: 1, backgroundColor: theme.color.surfaceSecondary,
    borderRadius: theme.radius.lg, borderWidth: 1, borderColor: theme.color.border,
    paddingHorizontal: theme.spacing.md, minHeight: 44, justifyContent: 'center',
  },
  input: { color: theme.color.onSurface, fontSize: 15, paddingVertical: 10, maxHeight: 120 },
  micBtn: {
    width: 44, height: 44, borderRadius: 22, borderWidth: 1, borderColor: theme.color.brand,
    alignItems: 'center', justifyContent: 'center', backgroundColor: theme.color.brandTertiary,
  },
  micActive: { backgroundColor: theme.color.error, borderColor: theme.color.error },
  sendBtn: {
    width: 44, height: 44, borderRadius: 22, backgroundColor: theme.color.brand,
    alignItems: 'center', justifyContent: 'center',
  },
  sendBtnDisabled: { opacity: 0.4 },

  drawerBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)' },
  drawer: {
    width: 300, height: '100%', backgroundColor: '#0A0A0C',
    borderRightWidth: 1, borderColor: theme.color.border, padding: theme.spacing.lg,
  },
  drawerHeader: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.md, marginBottom: theme.spacing.xl },
  drawerBrand: { color: theme.color.onSurface, fontSize: 18, fontWeight: '700', letterSpacing: 3 },
  drawerUser: { color: theme.color.onSurfaceSecondary, fontSize: 12, marginTop: 2 },
  drawerAction: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.md, paddingVertical: 12 },
  drawerActionText: { color: theme.color.onSurface, fontSize: 14, fontWeight: '500' },
  drawerSection: { color: theme.color.onSurfaceTertiary, fontSize: 11, letterSpacing: 2, marginTop: theme.spacing.lg, marginBottom: theme.spacing.sm },
  drawerFooter: { marginTop: 'auto', borderTopWidth: 1, borderColor: theme.color.border, paddingTop: theme.spacing.md },
  convRow: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.md, paddingVertical: 10, borderBottomWidth: 1, borderColor: theme.color.divider },
  convTitle: { color: theme.color.onSurface, fontSize: 13 },
  emptyList: { color: theme.color.onSurfaceTertiary, fontSize: 13, textAlign: 'center', paddingVertical: theme.spacing.lg },

  subHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  subTitle: { color: theme.color.onSurface, fontSize: 22, fontWeight: '700' },
  subDesc: { color: theme.color.onSurfaceSecondary, fontSize: 13, marginTop: 4 },
  memCard: {
    backgroundColor: theme.color.surfaceSecondary, borderRadius: theme.radius.md,
    padding: theme.spacing.lg, marginBottom: theme.spacing.sm, borderWidth: 1, borderColor: theme.color.border,
    flexDirection: 'row', alignItems: 'center', gap: theme.spacing.md,
  },
  memText: { color: theme.color.onSurface, fontSize: 14, flex: 1, lineHeight: 20 },

  settingsSection: { color: theme.color.onSurfaceTertiary, fontSize: 11, letterSpacing: 2, marginTop: theme.spacing.xl, marginBottom: theme.spacing.sm },
  settingsCard: { backgroundColor: theme.color.surfaceSecondary, borderRadius: theme.radius.md, padding: theme.spacing.lg, marginTop: theme.spacing.md, borderWidth: 1, borderColor: theme.color.border },
  settingLabel: { color: theme.color.onSurfaceSecondary, fontSize: 12, letterSpacing: 1 },
  settingValue: { color: theme.color.onSurface, fontSize: 16, fontWeight: '600', marginTop: 4 },
  settingSub: { color: theme.color.onSurfaceTertiary, fontSize: 12, marginTop: 2 },
  settingRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: theme.color.surfaceSecondary, borderRadius: theme.radius.md, padding: theme.spacing.lg, borderWidth: 1, borderColor: theme.color.border },
  wakeHint: { color: theme.color.onSurfaceTertiary, fontSize: 12, marginTop: theme.spacing.sm, lineHeight: 17 },
  langRow: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.sm },
  langChip: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: theme.radius.pill, backgroundColor: theme.color.surfaceSecondary, borderWidth: 1, borderColor: theme.color.border },
  langChipActive: { backgroundColor: theme.color.brand, borderColor: theme.color.brand },
  langChipText: { color: theme.color.onSurfaceSecondary, fontSize: 13, fontWeight: '600' },
  langChipTextActive: { color: theme.color.onBrandPrimary },
  toggle: { width: 46, height: 26, borderRadius: 13, backgroundColor: theme.color.surfaceTertiary, padding: 3, borderWidth: 1, borderColor: theme.color.border },
  toggleOn: { backgroundColor: theme.color.brand, borderColor: theme.color.brand },
  toggleDot: { width: 18, height: 18, borderRadius: 9, backgroundColor: theme.color.onSurfaceSecondary },
  toggleDotOn: { backgroundColor: theme.color.onBrandPrimary, transform: [{ translateX: 20 }] },
  signOutBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: theme.spacing.sm, marginTop: theme.spacing.xl, padding: theme.spacing.lg, borderRadius: theme.radius.md, borderWidth: 1, borderColor: theme.color.error },
});
