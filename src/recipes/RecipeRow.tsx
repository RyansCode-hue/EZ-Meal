import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Stars } from '@/components/Stars';
import { colors, fonts, radius, space, type } from '@/theme/tokens';
import { useSignedPhotoUrl } from './photos';
import { formatMinutes } from './quantity';
import { totalMinutes } from './types';

type Props = {
  recipe: { title: string; photo_path: string | null; prep_minutes: number | null; cook_minutes: number | null; cuisine: string | null; tags: string[] };
  onPress: () => void;
  rating?: number | null;
  /** Leads the line under the title, e.g. whose cookbook it is from. */
  source?: string;
  badge?: { icon: React.ComponentProps<typeof Ionicons>['name']; label: string };
};

// One recipe in a list: the household's own book and friends' cookbooks.
export function RecipeRow({ recipe, onPress, rating, source, badge }: Props) {
  const photo = useSignedPhotoUrl(recipe.photo_path);
  const mins = totalMinutes(recipe);
  const meta = [source, mins != null ? formatMinutes(mins) : null, recipe.cuisine].filter(Boolean).join(' · ');
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.row, pressed && { opacity: 0.9 }]}>
      <View style={styles.thumb}>
        {photo.data ? (
          <Image source={{ uri: photo.data }} style={StyleSheet.absoluteFill} contentFit="cover" transition={150} />
        ) : (
          <Ionicons name="restaurant-outline" size={24} color={colors.ruleStrong} />
        )}
      </View>
      <View style={styles.body}>
        <Text style={styles.title} numberOfLines={2}>
          {recipe.title}
        </Text>
        {meta ? <Text style={type.small}>{meta}</Text> : null}
        <View style={styles.footer}>
          {rating != null ? <Stars value={rating} size={14} /> : null}
          {badge ? (
            <View style={styles.badge}>
              <Ionicons name={badge.icon} size={14} color={colors.accent} />
              <Text style={[type.small, { color: colors.accent }]}>{badge.label}</Text>
            </View>
          ) : null}
          {recipe.tags.length ? (
            <Text style={[type.small, { flexShrink: 1 }]} numberOfLines={1}>
              {recipe.tags.join(' · ')}
            </Text>
          ) : null}
        </View>
      </View>
      <Ionicons name="chevron-forward" size={18} color={colors.ruleStrong} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.rule },
  thumb: { width: 64, height: 64, borderRadius: radius.md, backgroundColor: colors.ground, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  body: { flex: 1, gap: 2 },
  title: { fontFamily: fonts.bodySemibold, fontSize: 17, color: colors.ink },
  footer: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: 2 },
  badge: { flexDirection: 'row', alignItems: 'center', gap: 4 },
});
