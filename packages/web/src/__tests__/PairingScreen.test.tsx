// The sign-in screen (spec/14 § Pairing screen): each step is a title and one
// kind of content. Approve from another device waits for Allow, then takes the
// code and signs in on the sixth digit; a token signs in as soon as it is in.

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { PairingScreen } from '../components/PairingScreen.js';
import { api, ApiError } from '../api/rest.js';
import { clearCredential, loadCredential } from '../lib/credential.js';

function b64url(o: unknown): string {
  return btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function jwt(payload: Record<string, unknown>): string {
  return `${b64url({ alg: 'EdDSA' })}.${b64url(payload)}.sig`;
}

const title = () => screen.getByTestId('pairing-title').textContent?.replace(/\u2011/g, '-');

beforeEach(() => {
  vi.spyOn(api, 'signInRequest').mockResolvedValue({ id: 'r1', secret: 's1', expiresAt: 1 });
  vi.spyOn(api, 'signInState').mockResolvedValue({ state: 'pending' });
});

afterEach(() => {
  cleanup();
  clearCredential();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function toCode(): Promise<void> {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.mocked(api.signInState).mockResolvedValue({ state: 'approved' });
  fireEvent.click(screen.getByTestId('signin-ask'));
  await waitFor(() => expect(title()).toBe('Tap Allow on another device'));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  await waitFor(() => expect(title()).toBe('Enter the code'));
}

const typeCode = (value: string) =>
  fireEvent.change(screen.getByTestId('signin-code-input'), { target: { value } });

describe('PairingScreen', () => {
  it('opens on Sign in with the two ways in, and asks nothing until clicked', async () => {
    render(<PairingScreen onPaired={() => {}} />);
    expect(title()).toBe('Sign in');
    expect(screen.getByTestId('signin-ask')).toHaveTextContent('Approve from another device');
    expect(screen.getByTestId('signin-token')).toHaveTextContent('Paste a token');
    await new Promise((r) => setTimeout(r, 20));
    expect(api.signInRequest).not.toHaveBeenCalled();
  });

  it('waits for Allow without asking for a code', async () => {
    render(<PairingScreen onPaired={() => {}} />);
    fireEvent.click(screen.getByTestId('signin-ask'));
    await waitFor(() => expect(title()).toBe('Tap Allow on another device'));
    expect(screen.queryByTestId('signin-code-input')).toBeNull();
    expect(api.signInRequest).toHaveBeenCalledTimes(1);
  });

  it('signs in on the sixth digit of the code', async () => {
    const onPaired = vi.fn();
    const token = jwt({ surface_id: 'web-2' });
    vi.spyOn(api, 'signInRedeem').mockResolvedValue({ credential: token });
    render(<PairingScreen onPaired={onPaired} />);
    await toCode();
    typeCode('12345');
    expect(api.signInRedeem).not.toHaveBeenCalled();
    typeCode('123456');
    await waitFor(() => expect(onPaired).toHaveBeenCalled());
    expect(api.signInRedeem).toHaveBeenCalledWith('r1', 's1', '123456');
    expect(loadCredential()).toBe(token);
  });

  it('a wrong code says so in the title, and the next digit starts again', async () => {
    vi.spyOn(api, 'signInRedeem').mockRejectedValue(
      new ApiError(403, 'wrong', { error: 'wrong_code' }),
    );
    render(<PairingScreen onPaired={() => {}} />);
    await toCode();
    typeCode('000000');
    await waitFor(() => expect(title()).toBe('Wrong code'));
    expect(screen.getByTestId('signin-code-input').closest('.code-cells')).toHaveClass('bad');
    typeCode('0000007');
    expect(title()).toBe('Enter the code');
    expect((screen.getByTestId('signin-code-input') as HTMLInputElement).value).toBe('7');
  });

  it.each([
    ['locked', 'Too many wrong codes'],
    ['expired', 'Request timed out'],
  ])('a %s request goes back to the start, saying so', async (error, said) => {
    vi.spyOn(api, 'signInRedeem').mockRejectedValue(new ApiError(409, error, { error }));
    render(<PairingScreen onPaired={() => {}} />);
    await toCode();
    typeCode('123456');
    await waitFor(() => expect(title()).toBe(said));
    expect(screen.getByTestId('signin-ask')).toBeTruthy();
  });

  it('a failure to ask is said and logged', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(api.signInRequest).mockRejectedValue(new Error('offline'));
    render(<PairingScreen onPaired={() => {}} />);
    fireEvent.click(screen.getByTestId('signin-ask'));
    await waitFor(() => expect(title()).toBe('Couldn’t reach Patch'));
    expect(log).toHaveBeenCalledWith('Could not ask your other devices: offline');
  });

  it.each([
    ['denied', 'Sign-in denied'],
    ['expired', 'Request timed out'],
  ])('a %s request comes back with the title saying so', async (state, said) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(api.signInState).mockResolvedValue({ state: state as 'denied' });
    render(<PairingScreen onPaired={() => {}} />);
    fireEvent.click(screen.getByTestId('signin-ask'));
    await waitFor(() => expect(title()).toBe('Tap Allow on another device'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    await waitFor(() => expect(title()).toBe(said));
  });

  it('× goes back to the first title and withdraws the request', async () => {
    vi.spyOn(api, 'signInCancel').mockResolvedValue({ ok: true });
    render(<PairingScreen onPaired={() => {}} rejectedReason="surface revoked" />);
    fireEvent.click(screen.getByTestId('signin-ask'));
    await waitFor(() => expect(title()).toBe('Tap Allow on another device'));
    fireEvent.click(screen.getByTestId('signin-cancel'));
    expect(title()).toBe('This device was removed');
    expect(api.signInCancel).toHaveBeenCalledWith('r1', 's1');
  });

  it('a withdrawal that fails is logged', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(api, 'signInCancel').mockRejectedValue(new Error('offline'));
    render(<PairingScreen onPaired={() => {}} />);
    await toCode();
    fireEvent.click(screen.getByTestId('signin-cancel'));
    await waitFor(() =>
      expect(log).toHaveBeenCalledWith('Could not cancel the sign-in request: offline'),
    );
    expect(title()).toBe('Sign in');
  });

  it('a dropped poll keeps waiting; three in a row say Patch cannot be reached', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(api.signInState).mockRejectedValue(new Error('offline'));
    render(<PairingScreen onPaired={() => {}} />);
    fireEvent.click(screen.getByTestId('signin-ask'));
    await waitFor(() => expect(title()).toBe('Tap Allow on another device'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(title()).toBe('Tap Allow on another device');
    expect(log).toHaveBeenCalledWith('Could not check the sign-in request: offline');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    await waitFor(() => expect(title()).toBe('Couldn’t reach Patch'));
  });

  it('a request the server no longer knows has timed out', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(api.signInState).mockRejectedValue(new ApiError(404, 'gone', {}));
    render(<PairingScreen onPaired={() => {}} />);
    fireEvent.click(screen.getByTestId('signin-ask'));
    await waitFor(() => expect(title()).toBe('Tap Allow on another device'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    await waitFor(() => expect(title()).toBe('Request timed out'));
  });

  it('a code that cannot reach the server stays on the code, and typing again retries', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(api, 'signInRedeem').mockRejectedValueOnce(new Error('offline'));
    render(<PairingScreen onPaired={() => {}} />);
    await toCode();
    typeCode('123456');
    await waitFor(() => expect(title()).toBe('Couldn’t reach Patch'));
    expect(log).toHaveBeenCalledWith('Could not sign in: offline');
    expect((screen.getByTestId('signin-code-input') as HTMLInputElement).value).toBe('');
    typeCode('1');
    expect(title()).toBe('Enter the code');
  });

  it('a code pasted over a wrong one replaces it', async () => {
    vi.spyOn(api, 'signInRedeem')
      .mockRejectedValueOnce(new ApiError(403, 'wrong', { error: 'wrong_code' }))
      .mockResolvedValue({ credential: jwt({ surface_id: 'web-3' }) });
    render(<PairingScreen onPaired={() => {}} />);
    await toCode();
    typeCode('000000');
    await waitFor(() => expect(title()).toBe('Wrong code'));
    expect(screen.getByTestId('signin-code-input')).toHaveAttribute('maxLength', '12');
    typeCode('000000482913');
    await waitFor(() => expect(api.signInRedeem).toHaveBeenLastCalledWith('r1', 's1', '482913'));
  });

  it('with no account on the server, goes straight to the token', async () => {
    vi.mocked(api.signInRequest).mockRejectedValue(new ApiError(400, 'no account', {}));
    render(<PairingScreen onPaired={() => {}} />);
    fireEvent.click(screen.getByTestId('signin-ask'));
    await waitFor(() => expect(title()).toBe('Paste a token'));
    expect(screen.getByTestId('pairing-input')).toBeTruthy();
  });

  describe('a token', () => {
    function openToken(onPaired = vi.fn()) {
      render(<PairingScreen onPaired={onPaired} />);
      fireEvent.click(screen.getByTestId('signin-token'));
      return { onPaired, box: screen.getByTestId('pairing-input') };
    }

    it('signs in as soon as a well-formed one the server accepts is in the box', async () => {
      vi.spyOn(api, 'credentialStatus').mockResolvedValue(200);
      const token = jwt({ surface_id: 'web-1' });
      const { onPaired, box } = openToken();
      fireEvent.change(box, { target: { value: `  ${token}  ` } });
      await waitFor(() => expect(onPaired).toHaveBeenCalledTimes(1));
      expect(api.credentialStatus).toHaveBeenCalledWith(token);
      expect(loadCredential()).toBe(token);
    });

    it('one the server refuses is named, and nothing is stored', async () => {
      vi.spyOn(api, 'credentialStatus').mockResolvedValue(401);
      const { onPaired, box } = openToken();
      fireEvent.change(box, { target: { value: jwt({ surface_id: 'elsewhere' }) } });
      await waitFor(() => expect(title()).toBe('Token not recognised'));
      expect(onPaired).not.toHaveBeenCalled();
      expect(loadCredential()).toBeNull();
    });

    it.each([
      ['an unexpected answer', () => Promise.resolve(500), 'Could not check the token: HTTP 500'],
      [
        'no answer',
        () => Promise.reject(new Error('offline')),
        'Could not check the token: offline',
      ],
    ])('%s says Patch cannot be reached, and is logged', async (_, answer, logged) => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(api, 'credentialStatus').mockImplementation(answer);
      const { onPaired, box } = openToken();
      fireEvent.change(box, { target: { value: jwt({ surface_id: 'web-1' }) } });
      await waitFor(() => expect(title()).toBe('Couldn’t reach Patch'));
      expect(log).toHaveBeenCalledWith(logged);
      expect(onPaired).not.toHaveBeenCalled();
    });

    it('an answer for a token no longer in the box is ignored', async () => {
      let accept: (s: number) => void = () => {};
      vi.spyOn(api, 'credentialStatus').mockImplementation(
        () => new Promise<number>((r) => (accept = r)),
      );
      const { onPaired, box } = openToken();
      fireEvent.change(box, { target: { value: jwt({ surface_id: 'web-1' }) } });
      fireEvent.click(screen.getByTestId('signin-cancel'));
      await act(async () => accept(200));
      expect(onPaired).not.toHaveBeenCalled();
      expect(title()).toBe('Sign in');
    });

    it('typing part of one waits quietly', () => {
      const { onPaired, box } = openToken();
      fireEvent.change(box, { target: { value: 'eyJ' } });
      expect(title()).toBe('Paste a token');
      expect(onPaired).not.toHaveBeenCalled();
    });

    it('pasting something else names it as not a token', () => {
      const { onPaired, box } = openToken();
      fireEvent.paste(box, { clipboardData: { getData: () => '123456' } });
      expect(title()).toBe('Not a credential token');
      expect(onPaired).not.toHaveBeenCalled();
      expect(loadCredential()).toBeNull();
    });

    it('⌘↵ on something else names it; on an empty box does nothing', () => {
      const { box } = openToken();
      fireEvent.keyDown(box, { key: 'Enter', metaKey: true });
      expect(title()).toBe('Paste a token');
      fireEvent.change(box, { target: { value: 'nope' } });
      fireEvent.keyDown(box, { key: 'Enter', metaKey: true });
      expect(title()).toBe('Not a credential token');
    });

    it('bare ↵ is a newline, not a sign-in', () => {
      const { box } = openToken();
      fireEvent.change(box, { target: { value: 'nope' } });
      fireEvent.keyDown(box, { key: 'Enter' });
      expect(title()).toBe('Paste a token');
    });
  });
});
