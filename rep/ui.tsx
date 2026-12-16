import { Ionicons } from '@expo/vector-icons';
import { ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from 'react-native';

export const c = { bg: '#2C2C2A', card: '#444441', text: '#F1EFE8', dim: '#B4B2A9', faint: '#888780', accent: '#AFA9EC', onAccent: '#26215C', ring: '#3C3489', hill: '#343432', river: '#34395C', road: '#5F5E5A', tree: '#3D5248', gold: '#EF9F27' };

export type IconName = keyof typeof Ionicons.glyphMap;
export const t = {
  h: { color: c.text, fontSize: 24, fontWeight: '500' as const },
  body: { color: c.text, fontSize: 16, lineHeight: 23 },
  dim: { color: c.dim, fontSize: 14, lineHeight: 20 },
};

export function Button({ label, onPress, quiet, disabled }: { label: string; onPress: () => void; quiet?: boolean; disabled?: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
      style={{ backgroundColor: quiet ? c.card : c.accent, borderRadius: 10, padding: 14, alignItems: 'center', opacity: disabled ? 0.4 : 1 }}>
      <Text style={{ color: quiet ? c.text : c.onAccent, fontSize: 17, fontWeight: '500' }}>{label}</Text>
    </Pressable>
  );
}

export const Card = ({ children, outlined }: { children: ReactNode; outlined?: boolean }) => (
  <View style={{ backgroundColor: c.card, borderRadius: 10, padding: 12, gap: 4, borderWidth: 1, borderColor: outlined ? c.accent : c.card }}>{children}</View>
);

// Scrolling content above, main actions pinned at the bottom within thumb reach.
export function Page({ children, actions, back }: { children: ReactNode; actions: ReactNode; back?: () => void }) {
  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, backgroundColor: c.bg }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 20, paddingTop: 64, gap: 12 }} keyboardShouldPersistTaps="handled">
        {back && (
          <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={back} hitSlop={12} style={{ alignSelf: 'flex-start' }}>
            <Ionicons name="arrow-back" size={24} color={c.dim} />
          </Pressable>
        )}
        {children}
      </ScrollView>
      <View style={{ padding: 20, paddingBottom: 40, gap: 12 }}>{actions}</View>
    </KeyboardAvoidingView>
  );
}

