import { fireEvent, render, waitFor } from '@testing-library/react-native';

jest.mock('expo-router', () => ({ Link: () => null }));
const mockSignIn = jest.fn();
jest.mock('@/auth/AuthProvider', () => ({ useAuth: () => ({ signIn: mockSignIn }) }));
const mockInvoke = jest.fn();
jest.mock('@/lib/supabase', () => ({ supabase: { functions: { invoke: (...a: unknown[]) => mockInvoke(...a) } } }));

const SignUp = require('../../app/(auth)/sign-up').default;

async function fill(screen: Awaited<ReturnType<typeof render>>, code: string) {
  const inputs = () => screen.container.queryAll((n) => n.type === 'TextInput');
  await fireEvent.changeText(inputs()[0], code);
  const startsHousehold = !!screen.queryByText('Household name');
  const values = [...(startsHousehold ? ['Friend Home'] : []), 'Sam', 'sam@example.com', 'password123', 'password123'];
  for (const [i, v] of values.entries()) await fireEvent.changeText(inputs()[i + 1], v);
  return startsHousehold;
}

beforeEach(() => {
  mockInvoke.mockReset().mockResolvedValue({ error: null });
  mockSignIn.mockReset();
});

describe('SignUp', () => {
  it('asks for a household name with a friend code and sends it', async () => {
    const screen = await render(<SignUp />);
    expect(await fill(screen, 'fr12ab34cd')).toBe(true);
    await fireEvent.press(screen.getByRole('button', { name: 'Create account' }));
    await waitFor(() => expect(mockSignIn).toHaveBeenCalled());
    expect(mockInvoke).toHaveBeenCalledWith('redeem-invite', { body: expect.objectContaining({ invite_code: 'FR12AB34CD', household_name: 'Friend Home' }) });
  });
  it('joins the existing household with a household code', async () => {
    const screen = await render(<SignUp />);
    expect(await fill(screen, 'F12AB34C')).toBe(false);
    await fireEvent.press(screen.getByRole('button', { name: 'Create account and join' }));
    await waitFor(() => expect(mockSignIn).toHaveBeenCalled());
    expect(mockInvoke.mock.calls[0][1].body).not.toHaveProperty('household_name');
  });
});
