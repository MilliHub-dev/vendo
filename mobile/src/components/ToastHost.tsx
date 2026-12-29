import { CheckCircle2 } from 'lucide-react-native';
import { useEffect } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { FadeOutUp, SlideInUp } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text } from '@/components/ui';
import { useToast } from '@/store/toast';
import { radius, shadows, spacing, useTheme } from '@/theme';

/** Shows the latest toast at the top for a few seconds. */
export function ToastHost() {
  const toast = useToast((s) => s.toast);
  const hide = useToast((s) => s.hide);
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(hide, 2800);
    return () => clearTimeout(timer);
  }, [toast, hide]);

  if (!toast) return null;
  return (
    <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { paddingTop: insets.top + spacing.sm, alignItems: 'center' }]}>
      <Animated.View key={toast.id} entering={SlideInUp.springify().damping(16)} exiting={FadeOutUp} style={[styles.toast, shadows.raised, { backgroundColor: colors.heading }]}>
        <Pressable accessibilityRole="alert" accessibilityLabel={[toast.title, toast.message].filter(Boolean).join('. ')} onPress={hide} style={styles.row}>
          {toast.emoji ? (
            <View style={[styles.emoji, { backgroundColor: 'rgba(255,255,255,0.12)' }]}>
              <Text style={{ fontSize: 20, lineHeight: 26 }} maxFontSizeMultiplier={1}>
                {toast.emoji}
              </Text>
            </View>
          ) : null}
          <View style={{ flex: 1 }}>
            <Text variant="smallMedium" style={{ color: colors.bg }}>
              {toast.title}
            </Text>
            {toast.message ? (
              <Text variant="caption" style={{ color: colors.bg, opacity: 0.75 }} numberOfLines={1}>
                {toast.message}
              </Text>
            ) : null}
          </View>
          <CheckCircle2 size={22} color={colors.success} fill={colors.bg} />
        </Pressable>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  toast: { width: '92%', maxWidth: 420, borderRadius: radius.pill },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.sm, paddingLeft: spacing.sm, paddingRight: spacing.lg },
  emoji: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
});
