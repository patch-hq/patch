// Settings → Devices → TV (spec/16 § TV): the TVs and their status, the
// bedtime, the PIN, and adding one.

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TvSection } from '../src/components/settings/DevicesSections';
import { renderRN, findHost, byTestId, textOf, actAsync, flush } from './testUtils/render';
import { api } from '../src/api/rest';
import { setRoute } from '../src/config';

vi.mock('../src/api/rest', () => ({
  api: {
    tv: vi.fn(),
    setTvBedtime: vi.fn(),
    setTvPin: vi.fn(),
    addDevice: vi.fn(),
    revoke: vi.fn(),
  },
}));

const state = (over = {}) => ({
  bedtimeStart: '22:00',
  bedtimeEnd: '08:00',
  bedtimeEndIsDefault: true,
  pinSet: false,
  lockedReason: null,
  problem: null,
  tvs: [{ id: 'tv1', label: 'Lounge', online: true }],
  ...over,
});

beforeEach(() => {
  vi.mocked(api.tv).mockReset().mockResolvedValue(state());
  vi.mocked(api.setTvBedtime).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(api.setTvPin).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(api.addDevice).mockReset();
  setRoute({ kind: 'direct', url: 'https://patch.example' });
});

describe('TV', () => {
  it('lists each TV with its status and says no PIN is set', async () => {
    const r = renderRN(<TvSection />);
    await actAsync(flush);
    expect(textOf(findHost(r.root, byTestId('tv-tv1')))).toContain('Lounge');
    expect(textOf(findHost(r.root, byTestId('tv-tv1')))).toContain('Online');
    expect(textOf(findHost(r.root, byTestId('tv-status')))).toBe('Not locked.');
  });

  it('saves a changed bedtime start, leaving the end at its default', async () => {
    const r = renderRN(<TvSection />);
    await actAsync(flush);
    expect(findHost(r.root, byTestId('tv-bedtime-save')).props.disabled).toBe(true);
    await actAsync(() =>
      findHost(r.root, byTestId('tv-bedtime-start')).props.onChangeText('21:30'),
    );
    await actAsync(async () => {
      findHost(r.root, byTestId('tv-bedtime-save')).props.onPress();
      await flush();
    });
    expect(api.setTvBedtime).toHaveBeenCalledWith('21:30', null);
  });

  it('sets a PIN of digits only', async () => {
    const r = renderRN(<TvSection />);
    await actAsync(flush);
    await actAsync(() => findHost(r.root, byTestId('tv-pin')).props.onChangeText('24a68'));
    await actAsync(async () => {
      findHost(r.root, byTestId('tv-pin-save')).props.onPress();
      await flush();
    });
    expect(api.setTvPin).toHaveBeenCalledWith('2468');
  });

  it('adds a TV and shows the setup commands with its token', async () => {
    vi.mocked(api.addDevice).mockResolvedValue({
      surfaceId: 'tv9',
      label: 'Den',
      token: 'TV-TOKEN',
    });
    const r = renderRN(<TvSection />);
    await actAsync(flush);
    await actAsync(() => findHost(r.root, byTestId('tv-name')).props.onChangeText('Den'));
    await actAsync(async () => {
      findHost(r.root, byTestId('tv-add')).props.onPress();
      await flush();
    });
    const text = textOf(findHost(r.root, byTestId('tv-setup-commands')));
    expect(text).toContain('TV-TOKEN');
    expect(text).toContain('https://patch.example');
  });

  it('shows a refusal', async () => {
    vi.mocked(api.setTvPin).mockRejectedValue(new Error('The PIN is 4 to 8 digits.'));
    const r = renderRN(<TvSection />);
    await actAsync(flush);
    await actAsync(() => findHost(r.root, byTestId('tv-pin')).props.onChangeText('1234'));
    await actAsync(async () => {
      findHost(r.root, byTestId('tv-pin-save')).props.onPress();
      await flush();
    });
    expect(textOf(findHost(r.root, byTestId('tv-error')))).toBe('The PIN is 4 to 8 digits.');
  });
});
