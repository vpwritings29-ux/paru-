import React, { useState } from 'react';
import {
  View, Text, TextInput, Pressable, StyleSheet, KeyboardAvoidingView, Platform,
  ScrollView, ActivityIndicator, useWindowDimensions,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { api, setToken, setUser } from '@/src/api';
import { theme } from '@/src/theme';

export default function AuthScreen() {
  const router = useRouter();
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { height } = useWindowDimensions();

  const submit = async () => {
    setError(null);
    if (!email || !password || (mode === 'signup' && !name)) {
      setError('Please fill all fields');
      return;
    }
    setLoading(true);
    try {
      const res = mode === 'signup'
        ? await api.signup(email.trim(), password, name.trim())
        : await api.signin(email.trim(), password);
      await setToken(res.token);
      await setUser(res.user);
      router.replace('/chat');
    } catch (e: any) {
      const msg = e?.message || 'Something went wrong';
      let display = msg;
      try {
        const parsed = JSON.parse(msg);
        if (typeof parsed.detail === 'string') display = parsed.detail;
        else if (Array.isArray(parsed.detail)) display = parsed.detail.map((d: any) => d.msg || d.type || 'invalid').join(', ');
      } catch {}
      if (display.length > 200) display = 'Sign in failed. Please check your details.';
      setError(display);
    } finally { setLoading(false); }
  };

  return (
    <View style={styles.root}>
      <Image
        source={{ uri: 'https://images.pexels.com/photos/9665194/pexels-photo-9665194.jpeg' }}
        style={StyleSheet.absoluteFillObject}
        contentFit="cover"
      />
      <LinearGradient
        colors={['rgba(5,5,6,0.6)', 'rgba(5,5,6,0.92)', 'rgba(5,5,6,1)']}
        style={StyleSheet.absoluteFillObject}
      />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ flex: 1 }}
      >
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          <View style={styles.brandWrap}>
            <View style={styles.logoDot}>
              <View style={styles.logoInner} />
            </View>
            <Text style={styles.brand} testID="brand-paru">PARU</Text>
            <Text style={styles.tagline}>Your personal AI assistant</Text>
          </View>

          <View style={styles.card}>
            <View style={styles.tabs}>
              <Pressable
                testID="tab-signin"
                onPress={() => setMode('signin')}
                style={[styles.tab, mode === 'signin' && styles.tabActive]}
              >
                <Text style={[styles.tabText, mode === 'signin' && styles.tabTextActive]}>Sign In</Text>
              </Pressable>
              <Pressable
                testID="tab-signup"
                onPress={() => setMode('signup')}
                style={[styles.tab, mode === 'signup' && styles.tabActive]}
              >
                <Text style={[styles.tabText, mode === 'signup' && styles.tabTextActive]}>Sign Up</Text>
              </Pressable>
            </View>

            {mode === 'signup' && (
              <View style={styles.inputWrap}>
                <Ionicons name="person-outline" size={18} color={theme.color.onSurfaceSecondary} />
                <TextInput
                  testID="name-input"
                  placeholder="Your name"
                  placeholderTextColor={theme.color.onSurfaceTertiary}
                  style={styles.input}
                  value={name}
                  onChangeText={setName}
                  autoCapitalize="words"
                />
              </View>
            )}

            <View style={styles.inputWrap}>
              <Ionicons name="mail-outline" size={18} color={theme.color.onSurfaceSecondary} />
              <TextInput
                testID="email-input"
                placeholder="Email"
                placeholderTextColor={theme.color.onSurfaceTertiary}
                style={styles.input}
                value={email}
                onChangeText={setEmail}
                autoCapitalize="none"
                keyboardType="email-address"
                autoCorrect={false}
              />
            </View>

            <View style={styles.inputWrap}>
              <Ionicons name="lock-closed-outline" size={18} color={theme.color.onSurfaceSecondary} />
              <TextInput
                testID="password-input"
                placeholder="Password"
                placeholderTextColor={theme.color.onSurfaceTertiary}
                style={styles.input}
                value={password}
                onChangeText={setPassword}
                secureTextEntry
              />
            </View>

            {error && <Text style={styles.error} testID="auth-error">{error}</Text>}

            <Pressable
              testID="auth-submit-button"
              style={({ pressed }) => [styles.submit, pressed && { opacity: 0.85 }]}
              onPress={submit}
              disabled={loading}
            >
              {loading
                ? <ActivityIndicator color="#000" />
                : <Text style={styles.submitText}>{mode === 'signin' ? 'Sign In' : 'Create Account'}</Text>}
            </Pressable>
          </View>

          <Text style={styles.footer}>Made for India. Speaks English, Hindi & Telugu.</Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.color.surface },
  scroll: { flexGrow: 1, justifyContent: 'center', padding: theme.spacing.xl, paddingTop: 60, paddingBottom: 40 },
  brandWrap: { alignItems: 'center', marginBottom: theme.spacing['2xl'] },
  logoDot: {
    width: 64, height: 64, borderRadius: 32, backgroundColor: theme.color.brandTertiary,
    borderWidth: 1, borderColor: theme.color.brand, alignItems: 'center', justifyContent: 'center',
    shadowColor: theme.color.brand, shadowOpacity: 0.6, shadowRadius: 20, shadowOffset: { width: 0, height: 0 },
  },
  logoInner: { width: 20, height: 20, borderRadius: 10, backgroundColor: theme.color.brand },
  brand: { color: theme.color.onSurface, fontSize: 34, fontWeight: '800', letterSpacing: 6, marginTop: theme.spacing.lg },
  tagline: { color: theme.color.onSurfaceSecondary, fontSize: 13, marginTop: theme.spacing.sm, letterSpacing: 1 },
  card: {
    backgroundColor: 'rgba(18,18,20,0.85)',
    borderRadius: theme.radius.lg,
    padding: theme.spacing.xl,
    borderWidth: 1, borderColor: theme.color.border,
  },
  tabs: { flexDirection: 'row', backgroundColor: theme.color.surface, borderRadius: theme.radius.pill, padding: 4, marginBottom: theme.spacing.lg },
  tab: { flex: 1, paddingVertical: 10, borderRadius: theme.radius.pill, alignItems: 'center' },
  tabActive: { backgroundColor: theme.color.brand },
  tabText: { color: theme.color.onSurfaceSecondary, fontWeight: '600', fontSize: 13, letterSpacing: 1 },
  tabTextActive: { color: theme.color.onBrandPrimary },
  inputWrap: {
    flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm,
    backgroundColor: theme.color.surface, borderRadius: theme.radius.md,
    paddingHorizontal: theme.spacing.md, marginBottom: theme.spacing.md,
    borderWidth: 1, borderColor: theme.color.border,
  },
  input: { flex: 1, color: theme.color.onSurface, paddingVertical: 14, fontSize: 15 },
  submit: {
    backgroundColor: theme.color.brand, borderRadius: theme.radius.pill,
    paddingVertical: 15, alignItems: 'center', marginTop: theme.spacing.sm,
    shadowColor: theme.color.brand, shadowOpacity: 0.5, shadowRadius: 16, shadowOffset: { width: 0, height: 0 },
  },
  submitText: { color: theme.color.onBrandPrimary, fontWeight: '700', letterSpacing: 1, fontSize: 15 },
  error: { color: theme.color.error, textAlign: 'center', marginBottom: theme.spacing.sm, fontSize: 13 },
  footer: { color: theme.color.onSurfaceTertiary, textAlign: 'center', marginTop: theme.spacing.xl, fontSize: 12 },
});
