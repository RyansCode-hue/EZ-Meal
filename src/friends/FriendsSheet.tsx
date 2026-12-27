import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { BottomSheet } from '@/components/BottomSheet';
import { Button } from '@/components/Button';
import { Notice } from '@/components/Notice';
import { TextField } from '@/components/TextField';
import { useHousehold } from '@/household/useHousehold';
import { confirm } from '@/lib/confirm';
import { describeError } from '@/lib/errors';
import { colors, fonts, radius, space, type } from '@/theme/tokens';
import { useAcceptFriendCode, useCancelFriendCode, useCreateFriendCode, useFriendCodes, useFriendCookbooks, useRemoveFriend, type FriendCookbook } from './hooks';

// Connecting to another household's cookbook: hand out a code, enter one, or
// disconnect. Connections go both ways.
export function FriendsSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { household } = useHousehold();
  const cookbooks = useFriendCookbooks();
  const codes = useFriendCodes();
  const create = useCreateFriendCode();
  const cancel = useCancelFriendCode();
  const accept = useAcceptFriendCode();
  const remove = useRemoveFriend();
  const [entered, setEntered] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fail = (e: unknown) => {
    setNotice(null);
    setError(describeError(e));
  };

  function connect() {
    if (!entered.trim()) return;
    setError(null);
    accept.mutate(entered.trim(), {
      onSuccess: (name) => {
        setEntered('');
        setNotice(`Connected to ${name}.`);
      },
      onError: fail,
    });
  }

  async function disconnect(c: FriendCookbook) {
    const ok = await confirm(`Disconnect from ${c.name}?`, "You will no longer see each other's cookbooks. Recipes already saved stay saved.", 'Disconnect', true);
    if (ok) remove.mutate(c.household_id, { onError: fail });
  }

  const loadError = cookbooks.error ?? codes.error;

  return (
    <BottomSheet visible={visible} onClose={onClose} title="Friends' cookbooks">
      <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={type.small}>Connected households can browse each other's recipes. Plans, groceries, pantries, ratings, and any recipe you hide stay private.</Text>
        {error ? <Notice kind="error">{error}</Notice> : null}
        {notice ? <Notice kind="info">{notice}</Notice> : null}
        {loadError ? <Notice kind="error">{`Could not load your connections. ${describeError(loadError)}`}</Notice> : null}

        {(cookbooks.data ?? []).map((c) => (
          <View key={c.household_id} style={styles.row}>
            <View style={{ flex: 1 }}>
              <Text style={styles.name}>{c.name}</Text>
              <Text style={type.small}>{`${c.recipe_count} recipe${c.recipe_count === 1 ? '' : 's'} shared with you`}</Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel={`Disconnect from ${c.name}`} hitSlop={6} onPress={() => disconnect(c)}>
              <Text style={styles.link}>Disconnect</Text>
            </Pressable>
          </View>
        ))}

        <Text style={type.label}>Invite a friend</Text>
        <Text style={type.small}>
          {household?.can_invite_households
            ? 'Send a code. If they are new, they enter it when creating their account and get a household of their own. Each code works once and lasts 14 days.'
            : 'Send a code to someone who already uses EZ Meal. Each code works once and lasts 14 days.'}
        </Text>
        {(codes.data ?? []).map((c) => (
          <View key={c.id} style={styles.row}>
            <View style={{ flex: 1 }}>
              <Text style={styles.code} selectable>
                {c.code}
              </Text>
              <Text style={type.small}>{`Expires ${new Date(c.expires_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`}</Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel={`Cancel code ${c.code}`} hitSlop={8} onPress={() => cancel.mutate(c.id, { onError: fail })}>
              <Ionicons name="close" size={20} color={colors.muted} />
            </Pressable>
          </View>
        ))}
        <Button title="Create a friend code" variant="secondary" loading={create.isPending} onPress={() => create.mutate(undefined, { onError: fail })} />

        <TextField label="Have a friend's code?" value={entered} onChangeText={(v) => setEntered(v.toUpperCase())} autoCapitalize="characters" autoCorrect={false} placeholder="FR and 8 characters" returnKeyType="done" onSubmitEditing={connect} />
        <Button title="Connect" loading={accept.isPending} disabled={!entered.trim()} onPress={connect} />
      </ScrollView>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  content: { gap: space.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 1, borderColor: colors.rule },
  name: { fontFamily: fonts.bodySemibold, fontSize: 16, color: colors.ink },
  code: { fontFamily: fonts.heading, fontSize: 22, letterSpacing: 2, color: colors.accent, fontVariant: ['tabular-nums'] },
  link: { fontFamily: fonts.bodySemibold, fontSize: 14, color: colors.accent, paddingVertical: 6 },
});
