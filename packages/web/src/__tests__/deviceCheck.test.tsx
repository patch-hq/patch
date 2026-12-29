import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { deviceChecker, setDeviceChecker, useCheckStore, type CheckStop } from '@patch/client';
import { CHECK_PROTOCOL, type SensitiveCard as Card } from '@patch/wire';
import { installDeviceChecker } from '../check/install.js';
import { SensitiveCard } from '../components/SensitiveCard.js';

const CARD: Card = {
  actionId: 'job.create-hidden',
  area: 'jobs',
  title: 'Create a job whose chats are hidden',
  details: [],
  canAlways: true,
};
const challenge = {
  id: 'c1',
  message: 'm',
  expiresAt: 1,
  webauthn: { challenge: 'x', userId: 'u', userName: 'n' },
};

const withBridge = (patch: unknown): void => {
  (window as unknown as { patch?: unknown }).patch = patch;
};
const required = (over = {}): void =>
  useCheckStore.setState({
    server: {
      protocol: CHECK_PROTOCOL,
      required: true,
      setUp: true,
      broken: false,
      enrolled: true,
      devices: [],
      requests: [],
      ...over,
    },
  });

afterEach(() => {
  cleanup();
  delete (window as unknown as { patch?: unknown }).patch;
  setDeviceChecker(null);
  useCheckStore.setState({ server: null, answering: {}, notice: null, join: null });
});

describe('the desktop app’s check', () => {
  it('signs the message and adds the key only to set up', async () => {
    const sign = vi.fn(async () => ({ signature: 'sig', publicKey: 'pub' }));
    withBridge({ check: { kind: 'p256', status: async () => 'ready', sign } });
    installDeviceChecker();
    const checker = deviceChecker()!;
    expect(await checker.prove(challenge, 'Pair a device', false)).toEqual({
      id: 'c1',
      kind: 'p256',
      signature: 'sig',
    });
    expect(await checker.prove(challenge, 'Pair a device', true)).toMatchObject({
      publicKey: 'pub',
    });
    expect(sign).toHaveBeenCalledWith('m', 'Pair a device');
  });

  it('passes a cancelled check on as cancelled', async () => {
    withBridge({
      check: { kind: 'ed25519', status: async () => 'ready', sign: async () => 'cancelled' },
    });
    installDeviceChecker();
    expect(await deviceChecker()!.prove(challenge, 'x', false)).toBe('cancelled');
  });

  it('has no check at all in an older app, and never a passkey in its place', () => {
    withBridge({});
    installDeviceChecker();
    expect(deviceChecker()).toBeNull();
  });
});

describe('a browser’s check', () => {
  it('is a passkey, and says it cannot check where the browser has none', async () => {
    installDeviceChecker();
    expect(deviceChecker()!.kind).toBe('webauthn');
    expect(await deviceChecker()!.status()).toBe('unsupported');
  });
});

describe('the sensitive card while the check is required', () => {
  const show = (): void => {
    render(<SensitiveCard card={CARD} requestId="r1" onAnswer={() => undefined} />);
  };

  it('tells an older desktop app to update and offers only Deny', () => {
    withBridge({});
    installDeviceChecker();
    required();
    show();
    expect(screen.getByTestId('check-note')).toHaveTextContent(
      'Update Patch on this device, or approve on another one',
    );
    expect(screen.queryByTestId('sensitive-approve')).toBeNull();
    expect(screen.getByTestId('sensitive-deny')).toBeEnabled();
  });

  it('says a browser that cannot check cannot, and offers only Deny', async () => {
    installDeviceChecker();
    required();
    show();
    expect(await screen.findByTestId('check-note')).toHaveTextContent(
      "This browser can't check it's you. Approve on another device.",
    );
    expect(screen.queryByTestId('sensitive-approve')).toBeNull();
  });

  it('shows nothing extra when the check is not required', () => {
    installDeviceChecker();
    required({ required: false });
    show();
    expect(screen.queryByTestId('check-note')).toBeNull();
    expect(screen.getByTestId('sensitive-approve')).toBeInTheDocument();
  });

  it.each<[CheckStop, string]>([
    ['cancelled', 'Not approved: the check was cancelled'],
    ['failed', 'Not approved: the check did not hold'],
    ['expired', 'Not approved: the check took too long'],
    ['unreadable', 'The check cannot be read on the server'],
    ['locked', 'Unlock this device, then approve again'],
    ['no-lock', 'Set a screen lock on this device to approve here'],
    ['no-policy', 'Install Patch from its .deb package to approve here'],
  ])('says %s and leaves every answer on offer', (stop, words) => {
    installDeviceChecker();
    show();
    act(() => useCheckStore.setState({ answering: { r1: stop } }));
    expect(screen.getByTestId('check-note')).toHaveTextContent(words);
    expect(screen.getByTestId('sensitive-approve')).toBeEnabled();
  });

  it('says why the server refused it', () => {
    installDeviceChecker();
    show();
    act(() =>
      useCheckStore.setState({ answering: { r1: { refused: 'This device cannot approve yet.' } } }),
    );
    expect(screen.getByTestId('check-note')).toHaveTextContent('This device cannot approve yet.');
    expect(screen.getByTestId('sensitive-approve')).toBeEnabled();
  });

  it('holds the answers while the check or the send is under way', () => {
    show();
    act(() => useCheckStore.setState({ answering: { r1: 'checking' } }));
    expect(screen.getByTestId('sensitive-approve')).toBeDisabled();
    expect(screen.getByTestId('sensitive-deny')).toBeEnabled();
  });
});
