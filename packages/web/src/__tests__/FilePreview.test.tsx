import { act, render } from '@testing-library/react';
import { api, noAnswer, useFilesStore, usePresenceStore, watchHostReturns } from '@patch/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilePreview } from '../files/FilePreview.js';

afterEach(() => vi.restoreAllMocks());

describe('FilePreview', () => {
  it('makes no object URL for bytes that land after the tab closed', async () => {
    let land!: (b: Blob) => void;
    vi.spyOn(api, 'hostFileRaw').mockReturnValue(new Promise<Blob>((r) => (land = r)));
    const make = vi.spyOn(URL, 'createObjectURL');
    const view = render(<FilePreview hostId="h" path="/p/a.png" />);
    view.unmount();
    await act(async () => land(new Blob(['x'])));
    expect(make).not.toHaveBeenCalled();
  });

  it('revokes the picture it made when the tab closes', async () => {
    vi.spyOn(api, 'hostFileRaw').mockResolvedValue(new Blob(['x']));
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:one');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockReturnValue();
    const view = render(<FilePreview hostId="h" path="/p/a.png" />);
    await act(async () => void (await Promise.resolve()));
    view.unmount();
    expect(revoke).toHaveBeenCalledWith('blob:one');
  });
});

describe('FilePreview on a link or host that comes back', () => {
  const raw = vi.spyOn(api, 'hostFileRaw');
  const make = vi.spyOn(URL, 'createObjectURL');

  beforeEach(() => {
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('h', true);
    make.mockReturnValue('blob:back');
    vi.spyOn(URL, 'revokeObjectURL').mockReturnValue();
    useFilesStore.getState()._reset();
    watchHostReturns();
  });

  it('shows the picture by itself when the link returns, with no press', async () => {
    raw.mockRejectedValueOnce(noAnswer(new TypeError('no link')));
    const view = render(<FilePreview hostId="h" path="/p/a.png" />);
    await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
    act(() => usePresenceStore.getState().setConnection('offline'));
    expect(view.getByText("Opens when you're back online")).toBeTruthy();
    raw.mockResolvedValueOnce(new Blob(['x']));
    act(() => usePresenceStore.getState().setConnection('connected'));
    await vi.waitFor(() => expect(view.getByAltText('a.png')).toBeTruthy());
  });

  it('shows the picture by itself when the host returns, with no press', async () => {
    usePresenceStore.getState().setHostOnline('h', false);
    raw.mockRejectedValueOnce(new Error('host away'));
    const view = render(<FilePreview hostId="h" path="/p/a.png" />);
    await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
    expect(view.getByText('This host is offline')).toBeTruthy();
    raw.mockResolvedValueOnce(new Blob(['x']));
    act(() => usePresenceStore.getState().setHostOnline('h', true));
    await vi.waitFor(() => expect(view.getByAltText('a.png')).toBeTruthy());
  });
});
