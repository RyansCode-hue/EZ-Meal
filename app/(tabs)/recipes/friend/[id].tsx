import { useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { Image } from 'expo-image';
import { useHousehold } from '@/household/useHousehold';
import { useCopyFriendRecipe, useFriendRecipe } from '@/friends/hooks';
import { IngredientList, StepList, recipeMetaLine } from '@/recipes/RecipeParts';
import { useSignedPhotoUrl } from '@/recipes/photos';
import { Button } from '@/components/Button';
import { Chip } from '@/components/Chip';
import { EmptyState } from '@/components/EmptyState';
import { Notice } from '@/components/Notice';
import { describeError } from '@/lib/errors';
import { colors, maxContentWidth, radius, space, type } from '@/theme/tokens';

// A recipe in a friend's cookbook. Read-only here; saving makes this
// household's own copy to edit, plan, rate, and shop for.
export default function FriendRecipeScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { household } = useHousehold();
  const recipe = useFriendRecipe(id);
  const copy = useCopyFriendRecipe();
  const photo = useSignedPhotoUrl(recipe.data?.photo_path);
  const [error, setError] = useState<string | null>(null);
  const r = recipe.data;

  async function onSave() {
    if (!r || !household) return;
    setError(null);
    try {
      const { id: newId, photoError } = await copy.mutateAsync({ recipe: r, householdId: household.id });
      if (photoError) setError(`Saved to your recipes, but the photo did not copy. ${describeError(photoError)}`);
      else router.replace(`/recipes/${newId}`);
    } catch (e) {
      setError(describeError(e));
    }
  }

  return (
    <>
      <Stack.Screen options={{ title: r?.title ?? '' }} />
      {recipe.isPending ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.accent} size="large" />
        </View>
      ) : recipe.isError ? (
        <View style={styles.center}>
          <Notice kind="error">{`Could not load this recipe. ${describeError(recipe.error)}`}</Notice>
        </View>
      ) : !r ? (
        <EmptyState icon="eye-off-outline" title="Not shared anymore" body="This recipe was hidden or removed, or the cookbook was disconnected." />
      ) : (
        <ScrollView contentContainerStyle={styles.content}>
          {r.photo_path ? <View style={styles.hero}>{photo.data ? <Image source={{ uri: photo.data }} style={StyleSheet.absoluteFill} contentFit="cover" transition={200} /> : null}</View> : null}
          {error ? <Notice kind="error">{error}</Notice> : null}
          <View style={styles.section}>
            <Text style={type.label}>{`From ${r.household_name}`}</Text>
            <Text style={type.title}>{r.title}</Text>
            <Text style={type.bodyMuted}>{[recipeMetaLine(r), r.servings ? `Serves ${r.servings}` : null].filter(Boolean).join(' · ')}</Text>
            {r.description ? <Text style={type.body}>{r.description}</Text> : null}
            {r.tags.length ? (
              <View style={styles.chips}>
                {r.tags.map((t) => (
                  <Chip key={t} label={t} />
                ))}
              </View>
            ) : null}
          </View>
          <View style={styles.card}>
            {r.copied_id ? (
              <Button title="Open your copy" onPress={() => router.replace(`/recipes/${r.copied_id}`)} />
            ) : (
              <>
                <Button title="Save to our recipes" loading={copy.isPending} onPress={onSave} />
                <Text style={type.small}>Saves your own copy to plan, shop for, and change. Their recipe stays as it is.</Text>
              </>
            )}
          </View>
          <IngredientList ingredients={r.ingredients} />
          <StepList steps={r.steps} />
          {r.source_url ? <Text style={[type.small, { textAlign: 'center' }]}>Source: {r.source_url}</Text> : null}
        </ScrollView>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl },
  content: { padding: space.lg, gap: space.lg, paddingBottom: space.xxl, width: '100%', maxWidth: maxContentWidth, alignSelf: 'center' },
  hero: { height: 220, borderRadius: radius.lg, overflow: 'hidden', backgroundColor: colors.rule },
  section: { gap: space.sm },
  card: { padding: space.lg, gap: space.sm, backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.rule },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, marginTop: space.xs },
});
