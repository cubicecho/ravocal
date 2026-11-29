import { describe, expect, it } from 'vitest';
import { formatDateTime } from './format.ts';
import { describePairingError, newlyPaired, PairingRefusal, setupWindowNote } from './sso.ts';

// The login page and Settings say what pairing did, why it was refused, and how long a new instance can be set up from
// its login page. The app has no component tests, so the words are tested here, where they are worked out.

const ENDS_AT = '2026-11-29T12:15:00.000Z';

/**
 * Builds what Apollo fails a mutation with, as far as the helpers read it.
 *
 * @param reason - The server's `extensions.reason`, or undefined for none.
 * @param message - The server's message.
 * @returns The error.
 */
function refusal(reason: string | undefined, message: string) {
  return Object.assign(new Error(message), {
    graphQLErrors: [{ message, extensions: { code: 'FORBIDDEN', ...(reason === undefined ? {} : { reason }) } }],
  });
}

describe('setupWindowNote', () => {
  it('says nothing once anyone has an account', () => {
    expect(setupWindowNote(null, false)).toBeNull();
    expect(setupWindowNote(undefined, true)).toBeNull();
  });

  it('says until when a new instance can be set up from the login page', () => {
    const note = setupWindowNote(ENDS_AT, true);
    expect(note?.isOpen).toBe(true);
    expect(note?.description).toContain(`Until ${formatDateTime(ENDS_AT)}`);
  });

  it('says when it closed, and both ways to open it again', () => {
    const note = setupWindowNote(ENDS_AT, false);
    expect(note?.isOpen).toBe(false);
    expect(note?.description).toContain(`closed at ${formatDateTime(ENDS_AT)}`);
    expect(note?.description).toContain('Restart the server');
    expect(note?.description).toContain('pair a provider from Settings');
  });
});

describe('newlyPaired', () => {
  it('names the provider a pairing added', () => {
    const after = [
      { providerId: 'oidc', name: 'Company SSO' },
      { providerId: 'heautou', name: 'heautou' },
    ];
    expect(newlyPaired(['oidc'], after)).toBe('heautou');
  });

  it('names none when nothing is new', () => {
    expect(newlyPaired(['oidc'], [{ providerId: 'oidc', name: 'Company SSO' }])).toBeUndefined();
  });
});

describe('describePairingError', () => {
  it.each([
    [PairingRefusal.SetupWindowClosed, 'Setting sign-in up here has closed'],
    [PairingRefusal.TooManyProviders, 'No room for another provider'],
    [PairingRefusal.AlreadyPaired, 'That provider is already set up'],
    [PairingRefusal.Expired, 'That setup URL has expired'],
  ])('heads a %s refusal for what it is, under the server’s sentence', (reason, title) => {
    expect(describePairingError(refusal(reason, 'What to do next.'), 'Fallback')).toEqual({
      title,
      description: 'What to do next.',
    });
  });

  it('falls back to the heading it is given for a refusal with no reason', () => {
    expect(describePairingError(refusal(undefined, 'Too many attempts.'), 'Couldn’t connect').title).toBe(
      'Couldn’t connect',
    );
  });
});
