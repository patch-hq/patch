// The chats a lifecycle view has loaded, under a heading per group of the
// sort in force, windowed so a long list costs what a short one does. A view
// that has bulk actions draws a check beside each row.
import { memo, useMemo, type JSX } from 'react';
import { groupKey, groupLabel, type ChatSortKey, type ViewKind } from '@patch/wire';
import type { QueryRow } from '../../lib/useChatQuery.js';
import { isSelected, type Selection } from '../../lib/chatQuerySelection.js';
import { useProjectLabel } from '../../lib/useProjectLabel.js';
import { ChatRowView } from '../SidebarChatRow.js';
import { WindowedRows } from '../WindowedRows.js';

type Item = { head: string; label: string } | { row: QueryRow };

/** `rows` with a heading wherever the group of the sort changes. */
export function withHeadings(rows: readonly QueryRow[], by: ChatSortKey, now: number): Item[] {
  const items: Item[] = [];
  let last: string | null | undefined;
  for (const r of rows) {
    const key = groupKey({ ...r.chat, ...r }, by);
    if (key !== '' && key !== last) {
      items.push({ head: `${by}:${key ?? ''}`, label: groupLabel(key, by, now) });
    }
    last = key;
    items.push({ row: r });
  }
  return items;
}

const SelectableRow = memo(function SelectableRow({
  row,
  kind,
  checked,
  onToggle,
}: {
  row: QueryRow;
  kind: ViewKind;
  checked: boolean | null;
  onToggle: (chatId: string) => void;
}): JSX.Element {
  const flag = { [kind]: true };
  const projectOf = useProjectLabel();
  return (
    <div className="cq-row" data-testid="cq-row">
      {checked === null ? null : (
        <input
          type="checkbox"
          className="cq-check"
          data-testid="cq-check"
          aria-label={`Select ${row.chat.name ?? row.chat.preview ?? row.chat.chatId}`}
          checked={checked}
          onChange={() => onToggle(row.chat.chatId)}
        />
      )}
      <ChatRowView
        row={row.chat}
        archivedAt={row.archivedAt}
        project={projectOf(row.chat.folder, row.chat.hostId)}
        {...flag}
      />
    </div>
  );
});

export function QueryList({
  kind,
  rows,
  by,
  selection,
  selectable,
  onToggle,
}: {
  kind: ViewKind;
  rows: readonly QueryRow[];
  by: ChatSortKey;
  selection: Selection;
  selectable: boolean;
  onToggle: (chatId: string) => void;
}): JSX.Element {
  const items = useMemo(() => withHeadings(rows, by, Date.now()), [rows, by]);
  return (
    <WindowedRows
      items={items}
      itemKey={(i) => ('head' in i ? i.head : i.row.chat.chatId)}
      renderItem={(i) =>
        'head' in i ? (
          <h2 className="cq-group" data-testid="cq-group">
            {i.label}
          </h2>
        ) : (
          <SelectableRow
            row={i.row}
            kind={kind}
            checked={selectable ? isSelected(selection, i.row.chat.chatId) : null}
            onToggle={onToggle}
          />
        )
      }
    />
  );
}
