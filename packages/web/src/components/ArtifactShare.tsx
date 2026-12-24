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
import { MenuButton } from './MenuButton.js';
import { COPY_FAILED, useCopy } from '../lib/useCopy.js';
import { serverOrigin } from '../lib/serverOrigin.js';
import { Toggle } from './Toggle.js';
import { refreshArtifact } from '../lib/artifactRefresh.js';

export function ArtifactShare({
  chatId,
  artifactId,
}: {
  chatId: string;
  artifactId: string;
}): JSX.Element {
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
    onSuccess: (next) => {
      queryClient.setQueryData(key, next);
      // Turning a share off ends every link to the page, the open tab's own included.
      if (next.url === null) {
        refreshArtifact(
          `/api/chats/${encodeURIComponent(chatId)}/artifact/${encodeURIComponent(artifactId)}`,
        );
      }
    },
    onError: (e) => pushError(errorCopy.failed('share'), { detail: e as Error }),
  });
  const url = data?.url ? new URL(data.url, serverOrigin()).href : null;
  const inputRef = useRef<HTMLInputElement | null>(null);
  const { state: copied, copy } = useCopy(url ?? '', inputRef);

  return (
    <MenuButton
      triggerProps={{
        className: `icon-btn artifact-pane-btn artifact-share-btn${url ? ' shared' : ''}`,
        'aria-label': 'Share',
        title: 'Share',
        'data-testid': 'artifact-pane-share',
      }}
      popup="dialog"
      popupClassName="artifact-share-menu"
      popupTestId="artifact-share-menu"
      popupLabel="Share"
      align="end"
      trigger={<Share2 size={14} aria-hidden />}
    >
      {() => (
        <>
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
        </>
      )}
    </MenuButton>
  );
}
