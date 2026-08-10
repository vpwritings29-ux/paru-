import { useEffect } from 'react';
import { View, ActivityIndicator, StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import { getToken } from '@/src/api';
import { theme } from '@/src/theme';

export default function Index() {
  const router = useRouter();
  useEffect(() => {
    (async () => {
      const t = await getToken();
      router.replace(t ? '/chat' : '/auth');
    })();
  }, []);
  return (
    <View style={styles.c} testID="splash-screen">
      <ActivityIndicator color={theme.color.brand} size="large" />
    </View>
  );
}
const styles = StyleSheet.create({
  c: { flex: 1, backgroundColor: theme.color.surface, alignItems: 'center', justifyContent: 'center' },
});
