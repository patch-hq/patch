import { useState, type JSX } from 'react';
import { Trash2 } from 'lucide-react';
import type { WebhookGroupView } from '@patch/wire/jobs';
import { useUiStore } from '../../stores/uiStore.js';
import { useWebhookWrite } from './hooks.js';
import { api } from '../../api/rest.js';
import { count } from './model.js';

/** Rename or delete any group. Nothing is written until Save; deleting a group ends the jobs and subscriptions on it. */
export function EditGroups({
  groups,
  onDone,
}: {
  groups: readonly WebhookGroupView[];
  onDone(): void;
}): JSX.Element {
  const confirm = useUiStore((s) => s.confirm);
  const [names, setNames] = useState<Record<string, string>>(() =>
    Object.fromEntries(groups.map((g) => [g.id, g.name])),
  );
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const write = useWebhookWrite(
    'save',
    async () => {
      for (const g of groups) {
        if (removed.has(g.id)) await api.deleteWebhookGroup(g.id);
        else if (names[g.id]?.trim() && names[g.id]!.trim() !== g.name) {
          await api.renameWebhookGroup(g.id, names[g.id]!.trim());
        }
      }
    },
    onDone,
  );
  const dropped = groups.filter((g) => removed.has(g.id));
  const jobs = dropped.reduce((n, g) => n + g.jobCount, 0);
  const save = (): void => {
    if (dropped.length === 0) return write.mutate();
    void confirm({
      title: 'Delete groups',
      message:
        `Delete ${dropped.map((g) => g.name).join(', ')}?` +
        (jobs > 0
          ? ` This ends ${jobs} ${jobs === 1 ? 'job or subscription' : 'jobs and subscriptions'} listening on it.`
          : ''),
      confirmLabel: 'Delete',
      danger: true,
    }).then((ok) => {
      if (ok) write.mutate();
    });
  };
  return (
    <section className="wh-gedit" aria-label="Edit groups" data-testid="wh-edit-groups">
      <h2 className="wh-gedit-h">Groups</h2>
      {groups
        .filter((g) => !removed.has(g.id))
        .map((g) => (
          <div className="wh-gedit-r" key={g.id}>
            <input
              value={names[g.id] ?? ''}
              aria-label={`Name of ${g.name}`}
              data-testid={`wh-gedit-name-${g.name}`}
              onChange={(e) => setNames({ ...names, [g.id]: e.target.value })}
            />
            <span className="wh-gedit-n">
              {count(g.addresses.length)} {g.addresses.length === 1 ? 'webhook' : 'webhooks'}
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-danger wh-ib"
              title="Delete group"
              aria-label={`Delete ${g.name}`}
              data-testid={`wh-gedit-delete-${g.name}`}
              onClick={() => setRemoved(new Set([...removed, g.id]))}
            >
              <Trash2 size={17} aria-hidden />
            </button>
          </div>
        ))}
      {groups.length === removed.size ? <p className="wh-none">No groups</p> : null}
      <div className="wh-actions">
        <button type="button" className="btn btn-lg" onClick={onDone}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-primary btn-lg"
          disabled={write.isPending}
          data-testid="wh-gedit-save"
          onClick={save}
        >
          Save
        </button>
      </div>
    </section>
  );
}
