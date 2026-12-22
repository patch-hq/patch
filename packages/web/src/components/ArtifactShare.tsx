// The artifact tab's share control (spec/14 § Artifacts — Sharing). Off, only
// signed-in viewers can open the page; on, a link anyone can open, until it is
// turned off again.

import { useRef } from 'react';
import type { JSX } from 'react';
import { Share2 } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { errorCopy } from '@patch/wire';
import { useLinkDown } from '@patch/client';
import { api } from '../api/rest.js';
import { useUiStore } from '../stores/uiStore.js';
import { useAnchoredMenu } from '../lib/useAnchoredMenu.js';
import { COPY_FAILED, useCopy } from '../lib/useCopy.js';
import { serverOrigin } from '../lib/serverOrigin.js';
import { Toggle } from './Toggle.js';

export function ArtifactShare({
  chatId,
  artifactId,
}: {
  chatId: string;
  artifactId: string;
}): JSX.Element {
  const menu = useAnchoredMenu();
  const linkDown = useLinkDown();
  const pushError = useUiStore((s) => s.pushError);
  const queryClient = useQueryClient();
  const key = ['artifact-share', chatId, artifactId];
  const { data } = useQuery({
    queryKey: key,
    queryFn: () => api.getArtifactShare(chatId, artifactId),
  });
  const set = useMutation({
    mutationFn: (shared: boolean) => api.setArtifactShare(chatId, artifactId, shared),
    onSuccess: (next) => queryClient.setQueryData(key, next),
    onError: (e) => pushError(errorCopy.failed('share'), { detail: e as Error }),
  });
  const url = data?.url ? new URL(data.url, serverOrigin()).href : null;
  const inputRef = useRef<HTMLInputElement | null>(null);
  const { state: copied, copy } = useCopy(url ?? '', inputRef);

  return (
    <>
      <button
        ref={menu.triggerRef}
        type="button"
        className={`icon-btn artifact-pane-btn artifact-share-btn${url ? ' shared' : ''}`}
        aria-label="Share"
        aria-expanded={menu.open}
        title="Share"
        data-testid="artifact-pane-share"
        onClick={menu.toggle}
      >
        <Share2 size={14} aria-hidden />
      </button>
      {menu.open ? (
        <div ref={menu.menuRef} className="artifact-share-menu" data-testid="artifact-share-menu">
          <h3>Share</h3>
          <Toggle
            checked={url !== null}
            onChange={(next) => set.mutate(next)}
            label="Anyone with the link"
            disabled={data === undefined || set.isPending || linkDown}
            testid="artifact-share-toggle"
          />
          {url ? (
            <div className="artifact-share-link">
              <input
                ref={inputRef}
                readOnly
                aria-label="Share link"
                data-testid="artifact-share-url"
                value={url}
                onFocus={(e) => e.currentTarget.select()}
              />
              <button
                type="button"
                className="btn"
                data-testid="artifact-share-copy"
                onClick={copy}
              >
                {copied === 'copied' ? 'Copied' : 'Copy'}
              </button>
            </div>
          ) : null}
          {copied === 'failed' ? (
            <p className="set-error" role="alert">
              {COPY_FAILED}
            </p>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
