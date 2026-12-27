import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { recipesKey } from '@/recipes/hooks';
import { copyRecipePhoto } from '@/recipes/photos';
import type { IngredientDraft, StepDraft } from '@/recipes/types';

export type FriendCookbook = { household_id: string; name: string; recipe_count: number };

export type FriendRecipeSummary = {
  id: string;
  household_id: string;
  household_name: string;
  title: string;
  photo_path: string | null;
  prep_minutes: number | null;
  cook_minutes: number | null;
  servings: number | null;
  cuisine: string | null;
  tags: string[];
  /** This household's saved copy, if there is one. */
  copied_id: string | null;
};

export type FriendRecipe = Omit<FriendRecipeSummary, 'household_id'> & {
  description: string | null;
  source_url: string | null;
  ingredients: IngredientDraft[];
  steps: StepDraft[];
};

export type FriendCode = { id: string; code: string; expires_at: string };

const friendsKey = ['friends'] as const;
const cookbooksKey = [...friendsKey, 'cookbooks'] as const;
const friendRecipesKey = [...friendsKey, 'recipes'] as const;
const codesKey = [...friendsKey, 'codes'] as const;

/** Friend codes start with FR; household invite codes are hexadecimal and never do. */
export function isFriendCode(code: string): boolean {
  return code.replace(/[^A-Za-z0-9]/g, '').toUpperCase().startsWith('FR');
}

export function useFriendCookbooks() {
  return useQuery({
    queryKey: cookbooksKey,
    queryFn: async (): Promise<FriendCookbook[]> => {
      const { data, error } = await supabase.rpc('friend_cookbooks');
      if (error) throw error;
      return data as FriendCookbook[];
    },
  });
}

export function useFriendRecipes() {
  return useQuery({
    queryKey: friendRecipesKey,
    queryFn: async (): Promise<FriendRecipeSummary[]> => {
      const { data, error } = await supabase.rpc('friend_recipes');
      if (error) throw error;
      return data as FriendRecipeSummary[];
    },
  });
}

/** Resolves to null when the recipe was hidden, deleted, or the cookbook disconnected. */
export function useFriendRecipe(id: string | undefined) {
  return useQuery({
    queryKey: [...friendsKey, 'recipe', id],
    enabled: !!id,
    queryFn: async (): Promise<FriendRecipe | null> => {
      const { data, error } = await supabase.rpc('friend_recipe', { p_id: id });
      if (error) throw error;
      return data as FriendRecipe | null;
    },
  });
}

/** Codes that can still be used. */
export function useFriendCodes() {
  return useQuery({
    queryKey: codesKey,
    queryFn: async (): Promise<FriendCode[]> => {
      const { data, error } = await supabase.from('friend_codes').select('id, code, expires_at').is('used_at', null).gt('expires_at', new Date().toISOString()).order('created_at', { ascending: false });
      if (error) throw error;
      return data as FriendCode[];
    },
  });
}

export function useCreateFriendCode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc('create_friend_code');
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: codesKey }),
  });
}

export function useCancelFriendCode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error, count } = await supabase.from('friend_codes').delete({ count: 'exact' }).eq('id', id);
      if (error) throw error;
      if (!count) throw new Error('That code was already removed.');
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: codesKey }),
  });
}

/** Connects to the household that made the code. Resolves to its name. */
export function useAcceptFriendCode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (code: string): Promise<string> => {
      const { data, error } = await supabase.rpc('accept_friend_code', { p_code: code });
      if (error) throw error;
      return data as string;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: friendsKey }),
  });
}

export function useRemoveFriend() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (householdId: string) => {
      const { data, error } = await supabase.rpc('remove_friend', { p_household: householdId });
      if (error) throw error;
      if (!data) throw new Error('You were already disconnected.');
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: friendsKey }),
  });
}

/**
 * Saves a friend's recipe as this household's own copy, photo included. The
 * recipe is kept even if the photo copy fails; `photoError` reports that.
 */
export function useCopyFriendRecipe() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ recipe, householdId }: { recipe: FriendRecipe; householdId: string }): Promise<{ id: string; photoError: unknown }> => {
      const { data, error } = await supabase.rpc('copy_friend_recipe', { p_id: recipe.id });
      if (error) throw error;
      const id = data as string;
      if (!recipe.photo_path) return { id, photoError: null };
      try {
        const photo_path = await copyRecipePhoto(recipe.photo_path, householdId, id);
        // Only fills an empty photo, so a copy saved earlier keeps one chosen since.
        const { error: uErr } = await supabase.from('recipes').update({ photo_path }).eq('id', id).is('photo_path', null);
        if (uErr) throw uErr;
        return { id, photoError: null };
      } catch (photoError) {
        return { id, photoError };
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: recipesKey });
      qc.invalidateQueries({ queryKey: friendsKey });
    },
  });
}
