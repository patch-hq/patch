// A file the server keeps is shown by an element that cannot send the surface's
// credential, so it is handed a link (spec/01 § Links). Until the link is here
// the element gets no address; a refusal is shown.

import type { JSX, ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { pageLink, useMediaLink } from '@patch/client';
import { serverUrl } from '../lib/serverOrigin.js';

interface FileUrl {
  url: string | undefined;
  error: string | null;
}

const NONE: FileUrl = { url: undefined, error: null };

/** `address` as an element can load it: images, video, downloads. */
export function useFileUrl(address: string | null): FileUrl {
  const { url, error } = useMediaLink(address);
  return { url: url === null ? undefined : serverUrl(url), error };
}

/** An artifact's page, framed or opened in a tab, with a link it can save its state with. */
export function usePageUrl(address: string | null): FileUrl {
  const [got, setGot] = useState<(FileUrl & { address: string }) | null>(null);
  useEffect(() => {
    if (address === null) return;
    let live = true;
    pageLink(address).then(
      (link) => live && setGot({ address, url: serverUrl(link), error: null }),
      (e: Error) => live && setGot({ address, url: undefined, error: e.message }),
    );
    return () => {
      live = false;
    };
  }, [address]);
  return got !== null && got.address === address ? got : NONE;
}

export function FileError({ error }: { error: string | null }): JSX.Element | null {
  return error === null ? null : (
    <span className="view-file-error" role="alert" data-testid="file-link-error">
      {error}
    </span>
  );
}

/** `useFileUrl` for places a hook cannot go: one of a list, or a conditional element. */
export function ServerFile({
  address,
  children,
}: {
  address: string | null;
  children: (url: string | undefined) => ReactNode;
}): JSX.Element {
  const { url, error } = useFileUrl(address);
  return (
    <>
      {children(url)}
      <FileError error={error} />
    </>
  );
}
