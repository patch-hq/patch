// What listens on a webhook or a group: the jobs that fire on it and the chats subscribed to it.

import { useState, type JSX } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/rest.js';
import { ContextMenu, type ContextMenuAnchor } from '../../components/ContextMenu.js';
import { openRef } from '../../lib/open.js';
import {
  OUTSIDE_ACCESS_WORDS,
  combineViews,
  outsideAccessLabel,
  useChatRowsOf,
  useOutsideSetByAccount,
} from '@patch/client';
import { LoadState } from '../../components/LoadState.js';
import { useQueryView } from '../../lib/useQueryView.js';
import type { OutsideAccess } from '@patch/wire/jobs';
import { useJobsQuery } from '../jobs/list/useJobsQuery.js';
import { useGroupList, useWebhookWrite } from './hooks.js';
import { Tag } from '../../components/Tag.js';

/** The webhook or group a Listening tab is about; a webhook also hears the groups it is in. */
export type ListeningOn =
  | { kind: 'address'; id: string; groups: readonly string[] }
  | { kind: 'group'; id: string };

function listensOn(
  t: { type?: string; address?: string | undefined; group?: string | undefined },
  on: ListeningOn,
): 'direct' | 'group' | null {
  if (t.type !== undefined && t.type !== 'webhook') return null;
  if (on.kind === 'group') return t.group === on.id ? 'direct' : null;
  if (t.address === on.id) return 'direct';
  return t.group !== undefined && on.groups.includes(t.group) ? 'group' : null;
}

interface Row {
  id: string;
  /** Set for a chat's subscription. */
  chatId?: string;
  name: string;
  kind: 'Chat' | 'Job';
  detail: string;
  /** Absent on a script job, which no agent reads. */
  access?: { granted: OutsideAccess | undefined };
}

export function Listening({ on }: { on: ListeningOn }): JSX.Element {
  const jobsRead = useJobsQuery();
  const { data } = jobsRead;
  const subs = useQuery({
    queryKey: ['webhook-subscriptions'],
    queryFn: () => api.listWebhookSubscriptions(),
  });
  const jobsView = useQueryView(jobsRead, jobsRead.retry);
  const subsView = useQueryView(subs, ['webhook-subscriptions']);
  const view = combineViews(jobsView.view, subsView.view);
  const loaded = data !== undefined && subs.data !== undefined;
  const { groups } = useGroupList();
  const subscriptions = subs.data?.subscriptions ?? [];
  const subChats = useChatRowsOf(subscriptions.map((s) => s.chatId));
  const setByAccount = useOutsideSetByAccount();
  const [menu, setMenu] = useState<{ row: Row; anchor: ContextMenuAnchor } | null>(null);
  const unsubscribe = useWebhookWrite('remove', (id: string) => api.unsubscribeWebhook(id));
  const setAccess = useWebhookWrite('save', (v: { id: string; full: boolean }) =>
    api.setOutsideAccess(v.id, v.full),
  );
  const groupName = (id: string | undefined): string | undefined =>
    groups.find((g) => g.id === id)?.name;
  const through = (via: 'direct' | 'group', group: string | undefined): string =>
    via === 'group' && groupName(group) ? `Through ${groupName(group)}` : '';

  const jobRows: Row[] = (data?.jobs ?? []).flatMap((job) => {
    // A subscription made by `patch watch webhook` is also listed as a job; it is read from its own list below.
    const via = job.subscription === true ? null : listensOn(job.trigger, on);
    if (via === null || job.archived === true) return [];
    const group = (job.trigger as { group?: string }).group;
    return [
      {
        id: job.id,
        name: job.name,
        kind: 'Job',
        detail: through(via, group),
        ...(job.action.type === 'script' ? {} : { access: { granted: job.outsideAccess } }),
      },
    ];
  });
  const subRows: Row[] = subscriptions.flatMap((s, i) => {
    const via = listensOn({ address: s.webhook?.id, group: s.group?.id }, on);
    if (via === null) return [];
    return [
      {
        id: s.id,
        chatId: s.chatId,
        name: subChats[i]?.name ?? 'Chat',
        kind: 'Chat',
        access: { granted: s.outsideAccess },
        detail: [s.description, through(via, s.group?.id)].filter(Boolean).join(', '),
      },
    ];
  });
  const rows = [...jobRows, ...subRows];

  if (!loaded) {
    return (
      <LoadState
        view={view}
        failed={{
          text: `Failed to load: ${(jobsRead.error ?? (subs.error as Error | null))?.message}`,
        }}
        onRetry={() => {
          jobsView.retry();
          subsView.retry();
        }}
      />
    );
  }
  return (
    <section className="wh-card" data-testid="wh-listening">
      {rows.length === 0 ? (
        <p className="wh-none" data-testid="wh-nobody">
          Nothing is listening
        </p>
      ) : null}
      {rows.map((r) => (
        <div className="wh-w" key={r.id} data-testid="wh-listener">
          <div className="wh-w-top">
            <span className="wh-w-name">{r.name}</span>
            <Tag>{r.kind}</Tag>
            {r.access ? (
              <Tag>{outsideAccessLabel(setByAccount ? 'granted' : r.access.granted)}</Tag>
            ) : null}
            <span className="wh-sp" />
            <button
              type="button"
              className="btn btn-ghost wh-ib"
              title="More"
              aria-label={`More for ${r.name}`}
              onClick={(e) => {
                const b = e.currentTarget.getBoundingClientRect();
                setMenu({
                  row: r,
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
            ? [
                menu.row.chatId
                  ? {
                      id: 'chat',
                      label: 'Open chat',
                      icon: null,
                      run: () => openRef({ kind: 'chat', chatId: menu.row.chatId as string }),
                    }
                  : {
                      id: 'job',
                      label: 'Open job',
                      icon: null,
                      run: () => openRef({ kind: 'job', jobId: menu.row.id }),
                    },
                ...(menu.row.access && !setByAccount
                  ? [
                      {
                        id: 'access',
                        label: menu.row.access.granted
                          ? OUTSIDE_ACCESS_WORDS.ask
                          : OUTSIDE_ACCESS_WORDS.settings,
                        icon: null,
                        run: () =>
                          setAccess.mutate({
                            id: menu.row.id,
                            full: !menu.row.access?.granted,
                          }),
                      },
                    ]
                  : []),
                ...(menu.row.chatId
                  ? [
                      {
                        id: 'unsubscribe',
                        label: 'Unsubscribe',
                        icon: null,
                        danger: true,
                        run: () => unsubscribe.mutate(menu.row.id),
                      },
                    ]
                  : []),
              ]
            : []
        }
      />
    </section>
  );
}
