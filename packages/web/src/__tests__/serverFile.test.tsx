// Files the server keeps are shown with a link, and fetched with the credential
// (spec/01 § Links).

import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { mediaApi } from '../../../client/dist/rest/endpoints/media.js';
import { ServerFile, usePageUrl, FileError } from '../components/ServerFile.js';
import { galleryOf, imagePreview } from '@patch/client';
import { PreviewViewer } from '../components/preview/PreviewViewer.js';
import { Markdown } from '../components/Markdown.js';
import { copyImageToClipboard } from '../lib/copyImage.js';
import { captureDocument } from '../lib/padCapture.js';

const file = '/api/chats/c1/attachment/a1';

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as unknown as { patch?: unknown }).patch;
});

function Page({ address }: { address: string | null }) {
  const { url, error } = usePageUrl(address);
  return (
    <>
      <a data-testid="page" href={url}>
        page
      </a>
      <FileError error={error} />
    </>
  );
}

const linked = (address: string | null) => (
  <ServerFile address={address}>{(url) => <img alt="f" src={url} />}</ServerFile>
);

describe('ServerFile', () => {
  it('hands the element no address until the link is here', async () => {
    render(linked(`${file}?w=320`));
    expect(screen.getByRole('img')).not.toHaveAttribute('src');
    await waitFor(() =>
      expect(screen.getByRole('img')).toHaveAttribute('src', `${file}?link=test&w=320`),
    );
  });

  it('leaves an address that is not a server file as it is', () => {
    render(linked('blob:x'));
    expect(screen.getByRole('img')).toHaveAttribute('src', 'blob:x');
    expect(mediaApi.mediaLinks).not.toHaveBeenCalled();
  });

  it('shows a refusal', async () => {
    vi.mocked(mediaApi.mediaLinks).mockRejectedValue(new Error('refused'));
    render(linked(file));
    expect(await screen.findByTestId('file-link-error')).toHaveTextContent('refused');
    expect(screen.getByRole('img')).not.toHaveAttribute('src');
  });
});

describe('usePageUrl', () => {
  it('gives an artifact page the link that may save its state', async () => {
    render(<Page address="/api/chats/c1/artifact/p1" />);
    await waitFor(() =>
      expect(screen.getByTestId('page')).toHaveAttribute(
        'href',
        '/api/chats/c1/artifact/p1?link=write',
      ),
    );
  });

  it('shows a refusal, and asks nothing for no address', async () => {
    vi.mocked(mediaApi.viewArtifact).mockRejectedValue(new Error('refused'));
    const view = render(<Page address={null} />);
    expect(mediaApi.viewArtifact).not.toHaveBeenCalled();
    view.rerender(<Page address="/api/chats/c1/artifact/p1" />);
    expect(await screen.findByTestId('file-link-error')).toHaveTextContent('refused');
    expect(screen.getByTestId('page')).not.toHaveAttribute('href');
  });
});

describe('the lightbox', () => {
  it('offers download only once it has a link, and downloads with it', async () => {
    let answer: () => void = () => {};
    vi.mocked(mediaApi.mediaLinks).mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = () =>
            resolve({ links: { [file]: `${file}?link=test` }, expiresAt: Date.now() + 86_400_000 });
        }),
    );
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<PreviewViewer gallery={galleryOf(imagePreview(file, 'x'), () => {})} />);
    fireEvent.contextMenu(screen.getByTestId('image-lightbox'));
    expect(screen.queryByText('Download image')).toBeNull();
    await waitFor(() => expect(mediaApi.mediaLinks).toHaveBeenCalled());
    answer();
    fireEvent.click(await screen.findByText('Download image'));
    expect((click.mock.contexts[0] as HTMLAnchorElement).getAttribute('href')).toBe(
      `${file}?link=test`,
    );
    expect(screen.getByTestId('lightbox-download')).toHaveAttribute('href', `${file}?link=test`);
    click.mockRestore();
  });
});

describe('fetching a server file', () => {
  it('copies an image with the credential, not a link', async () => {
    const png = new Blob(['x'], { type: 'image/png' });
    const fetchMock = vi.fn(async () => ({ ok: true, blob: async () => png }));
    vi.stubGlobal('fetch', fetchMock);
    const copyImagePng = vi.fn().mockResolvedValue(undefined);
    (window as unknown as { patch: unknown }).patch = { copyImagePng };
    Object.defineProperty(png, 'arrayBuffer', { value: async () => new ArrayBuffer(1) });
    await copyImageToClipboard(file);
    expect(fetchMock).toHaveBeenCalledWith(file, expect.objectContaining({ method: 'GET' }));
    expect(mediaApi.mediaLinks).not.toHaveBeenCalled();
  });

  it('inlines a linked image into a capture with the credential, and says when it cannot', async () => {
    document.body.innerHTML = `<img src="${file}?link=old&w=320">`;
    // jsdom's FileReader reads only its own Blob, so this answer is a stand-in for a Response.
    const fetchMock = vi.fn(async () => ({ ok: true, blob: async () => new Blob(['abc']) }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await captureDocument()).toMatch(/<img src="data:/);
    expect(fetchMock).toHaveBeenCalledWith(
      `${file}?w=320`,
      expect.objectContaining({ method: 'GET' }),
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"error":"attachment not found"}', { status: 404 })),
    );
    await expect(captureDocument()).rejects.toThrow(
      `could not inline ${file}: attachment not found`,
    );
    // Written past React, so no cleanup takes it away.
    document.body.innerHTML = '';
  });
});

describe('a markdown image', () => {
  it('loads a server file by its link', async () => {
    render(<Markdown content={`![shot](${file})`} />);
    await waitFor(() =>
      expect(screen.getByRole('img')).toHaveAttribute('src', `${file}?link=test`),
    );
  });
});
