// What listens on a webhook or a group: the jobs that fire on it and the chats subscribed to it.

import { useState, type JSX } from 'react';
import { MoreHorizontal } from 'lucide-react';
import type { Job } from '@patch/wire/jobs';
import { api } from '../../api/rest.js';
import { ContextMenu, type ContextMenuAnchor } from '../../components/ContextMenu.js';
import { openRef } from '../../lib/open.js';
import { useChatStore } from '../../stores/chatStore.js';
import { useJobsQuery } from '../jobs/list/useJobsQuery.js';
import { useGroupList, useWebhookWrite } from './hooks.js';

/** The webhook or group a Listening tab is about; a webhook also hears the groups it is in. */
export type ListeningOn =
  | { kind: 'address'; id: string; groups: readonly string[] }
  | { kind: 'group'; id: string };

function listensOn(job: Job, on: ListeningOn): 'direct' | 'group' | null {
  const t = job.trigger;
  if (t.type !== 'webhook') return null;
  if (on.kind === 'group') return t.group === on.id ? 'direct' : null;
  if (t.address === on.id) return 'direct';
  return t.group !== undefined && on.groups.includes(t.group) ? 'group' : null;
}

export function Listening({ on }: { on: ListeningOn }): JSX.Element {
  const { data, isLoading, error } = useJobsQuery();
  const { groups } = useGroupList();
  const chats = useChatStore((s) => s.chats);
  const [menu, setMenu] = useState<{ job: Job; anchor: ContextMenuAnchor } | null>(null);
  const unsubscribe = useWebhookWrite('remove', (id: string) => api.deleteJob(id));

  const rows = (data?.jobs ?? []).flatMap((job) => {
    const via = listensOn(job, on);
    if (via === null || job.archived === true) return [];
    const chatId =
      job.subscription === true && job.action.type === 'message' ? job.action.chatId : undefined;
    const viaName =
      via === 'group'
        ? groups.find((g) => g.id === (job.trigger as { group?: string }).group)?.name
        : undefined;
    return [
      {
        job,
        chatId,
        name: chatId ? (chats[chatId]?.name ?? 'Chat') : job.name,
        kind: chatId ? 'Chat' : 'Job',
        detail: [chatId ? job.name : '', viaName ? `Through ${viaName}` : '']
          .filter(Boolean)
          .join(', '),
      },
    ];
  });

  if (error) return <p className="wh-error">Failed to load: {(error as Error).message}</p>;
  return (
    <section className="wh-card" data-testid="wh-listening">
      {isLoading ? <p className="wh-none">Loading…</p> : null}
      {!isLoading && rows.length === 0 ? (
        <p className="wh-none" data-testid="wh-nobody">
          Nothing is listening
        </p>
      ) : null}
      {rows.map((r) => (
        <div className="wh-w" key={r.job.id} data-testid="wh-listener">
          <div className="wh-w-top">
            <span className="wh-w-name">{r.name}</span>
            <span className="wh-kind">{r.kind}</span>
            <span className="wh-sp" />
            <button
              type="button"
              className="btn btn-ghost wh-ib"
              title="More"
              aria-label={`More for ${r.name}`}
              onClick={(e) => {
                const b = e.currentTarget.getBoundingClientRect();
                setMenu({
                  job: r.job,
                  anchor: { x: b.right, y: b.bottom, source: e.currentTarget },
                });
              }}
            >
              <MoreHorizontal size={16} aria-hidden />
            </button>
          </div>
          {r.detail ? <div className="wh-w-d">{r.detail}</div> : null}
        </div>
      ))}
      <ContextMenu
        anchor={menu?.anchor ?? null}
        label="Listener actions"
        testId="wh-listener-menu"
        onClose={() => setMenu(null)}
        items={
          menu
            ? (() => {
                const job = menu.job;
                const chatId =
                  job.subscription === true && job.action.type === 'message'
                    ? job.action.chatId
                    : undefined;
                return [
                  chatId
                    ? {
                        id: 'chat',
                        label: 'Open chat',
                        icon: null,
                        run: () => openRef({ kind: 'chat', chatId }),
                      }
                    : {
                        id: 'job',
                        label: 'Open job',
                        icon: null,
                        run: () => openRef({ kind: 'job', jobId: job.id }),
                      },
                  ...(job.subscription === true
                    ? [
                        {
                          id: 'unsubscribe',
                          label: 'Unsubscribe',
                          icon: null,
                          danger: true,
                          run: () => unsubscribe.mutate(job.id),
                        },
                      ]
                    : []),
                ];
              })()
            : []
        }
      />
    </section>
  );
}
