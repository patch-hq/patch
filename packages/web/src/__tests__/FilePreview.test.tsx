import { act, render } from '@testing-library/react';
import { api } from '@patch/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
