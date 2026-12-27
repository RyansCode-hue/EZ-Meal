import { useMemo, useState } from 'react';
import { FlatList, ScrollView, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Button } from '@/components/Button';
import { Chip } from '@/components/Chip';
import { EmptyState } from '@/components/EmptyState';
import { Notice } from '@/components/Notice';
import { SearchField } from '@/components/SearchField';
import { describeError } from '@/lib/errors';
import { RecipeRow } from '@/recipes/RecipeRow';
import { maxContentWidth, space } from '@/theme/tokens';
import { FriendsSheet } from './FriendsSheet';
import { useFriendCookbooks, useFriendRecipes } from './hooks';

// The Friends side of the Recipes tab: every connected cookbook in one list,
// narrowed by search or by household.
export function FriendCookbooks({ header }: { header: React.ReactNode }) {
  const router = useRouter();
  const cookbooks = useFriendCookbooks();
  const recipes = useFriendRecipes();
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const books = cookbooks.data ?? [];
  // A filter left on a cookbook that has since been disconnected is ignored.
  const active = books.some((b) => b.household_id === picked) ? picked : null;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (recipes.data ?? []).filter((r) => {
      if (active && r.household_id !== active) return false;
      return !q || r.title.toLowerCase().includes(q) || (r.cuisine ?? '').toLowerCase().includes(q) || r.tags.some((t) => t.includes(q));
    });
  }, [recipes.data, search, active]);

  const error = cookbooks.error ?? recipes.error;
  const loading = cookbooks.isPending || recipes.isPending;

  return (
    <>
      <FlatList
        data={filtered}
        keyExtractor={(r) => r.id}
        renderItem={({ item }) => (
          <RecipeRow
            recipe={item}
            source={item.household_name}
            badge={item.copied_id ? { icon: 'checkmark-circle-outline', label: 'Saved' } : undefined}
            onPress={() => router.push(`/recipes/friend/${item.id}`)}
          />
        )}
        ListHeaderComponent={
          <View style={styles.header}>
            {header}
            {books.length ? <SearchField value={search} onChangeText={setSearch} label="Search friends' recipes" /> : null}
            {books.length > 1 ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
                {books.map((b) => (
                  <Chip key={b.household_id} label={b.name} active={active === b.household_id} onPress={() => setPicked(active === b.household_id ? null : b.household_id)} />
                ))}
              </ScrollView>
            ) : null}
            <Button title={books.length ? 'Manage friends' : 'Connect a friend'} variant="secondary" onPress={() => setSheetOpen(true)} />
            {error ? <Notice kind="error">{`Could not load friends' cookbooks. ${describeError(error)}`}</Notice> : null}
          </View>
        }
        ListEmptyComponent={
          loading || error ? null : !books.length ? (
            <EmptyState icon="people-outline" title="No friends' cookbooks yet" body="Connect with friends or family and browse each other's recipes. Your plan, groceries, and pantry stay private." />
          ) : recipes.data?.length ? (
            <EmptyState icon="filter-outline" title="No matches" body="Try a different search or another cookbook." />
          ) : (
            <EmptyState icon="book-outline" title="Nothing shared yet" body="Recipes your friends add will show up here." />
          )
        }
        contentContainerStyle={styles.list}
        ItemSeparatorComponent={() => <View style={{ height: space.sm }} />}
        refreshing={recipes.isRefetching}
        onRefresh={() => {
          void cookbooks.refetch();
          void recipes.refetch();
        }}
        keyboardShouldPersistTaps="handled"
      />
      <FriendsSheet visible={sheetOpen} onClose={() => setSheetOpen(false)} />
    </>
  );
}

const styles = StyleSheet.create({
  list: { padding: space.lg, paddingBottom: 96, width: '100%', maxWidth: maxContentWidth, alignSelf: 'center' },
  header: { gap: space.md, marginBottom: space.md },
  chips: { gap: space.sm, paddingVertical: 2 },
});
