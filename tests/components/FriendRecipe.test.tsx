import { fireEvent, render, waitFor } from '@testing-library/react-native';

const mockReplace = jest.fn();
jest.mock('expo-router', () => ({
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({ id: 'r1' }),
  useRouter: () => ({ replace: mockReplace }),
}));
jest.mock('@/household/useHousehold', () => ({ useHousehold: () => ({ household: { id: 'h1' } }) }));
jest.mock('@/recipes/photos', () => ({ useSignedPhotoUrl: () => ({ data: null }) }));
let mockRecipe: unknown = null;
const mockCopy = jest.fn();
jest.mock('@/friends/hooks', () => ({
  useFriendRecipe: () => ({ data: mockRecipe, isPending: false, isError: false }),
  useCopyFriendRecipe: () => ({ mutateAsync: mockCopy, isPending: false }),
}));

const FriendRecipeScreen = require('../../app/(tabs)/recipes/friend/[id]').default;

const recipe = {
  id: 'r1', household_name: 'Friend Home', title: 'Friend bread', description: null, photo_path: null, prep_minutes: 10, cook_minutes: 30, servings: 4, cuisine: null,
  tags: ['bread'], source_url: null, copied_id: null, ingredients: [{ quantity: 2, unit: 'cup', name: 'flour', preparation: null }], steps: [{ text: 'Bake.' }],
};

beforeEach(() => {
  mockReplace.mockReset();
  mockCopy.mockReset();
});

describe('FriendRecipeScreen', () => {
  it('shows whose recipe it is and saves a copy', async () => {
    mockRecipe = recipe;
    mockCopy.mockResolvedValue({ id: 'copy-1', photoError: null });
    const { getByText, getByRole } = await render(<FriendRecipeScreen />);
    expect(getByText('From Friend Home')).toBeTruthy();
    expect(getByText('flour')).toBeTruthy();
    await fireEvent.press(getByRole('button', { name: 'Save to our recipes' }));
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/recipes/copy-1'));
    expect(mockCopy).toHaveBeenCalledWith({ recipe, householdId: 'h1' });
  });
  it('says so when the recipe saved without its photo', async () => {
    mockRecipe = recipe;
    mockCopy.mockResolvedValue({ id: 'copy-1', photoError: new Error('storage down') });
    const { getByRole, findByText } = await render(<FriendRecipeScreen />);
    await fireEvent.press(getByRole('button', { name: 'Save to our recipes' }));
    expect(await findByText(/the photo did not copy. storage down/)).toBeTruthy();
    expect(mockReplace).not.toHaveBeenCalled();
  });
  it('opens the existing copy instead of saving twice', async () => {
    mockRecipe = { ...recipe, copied_id: 'mine' };
    const { getByRole, queryByRole } = await render(<FriendRecipeScreen />);
    expect(queryByRole('button', { name: 'Save to our recipes' })).toBeNull();
    await fireEvent.press(getByRole('button', { name: 'Open your copy' }));
    expect(mockReplace).toHaveBeenCalledWith('/recipes/mine');
  });
  it('explains a recipe that is no longer shared', async () => {
    mockRecipe = null;
    const { getByText } = await render(<FriendRecipeScreen />);
    expect(getByText('Not shared anymore')).toBeTruthy();
  });
});
