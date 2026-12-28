import { useCallback, useEffect, useState } from 'react';
import { AREA_LABELS, type Area } from '@patch/wire';
import { api } from '../rest/index.js';
import { reportSettingsRefusal } from '../stores/settingsWrite.js';
import { useServerLacks } from './serverLacks.js';

export interface AllowanceRow {
  chatId: string;
  area: Area;
  /** The chat's name; null while it has none. */
  chat: string | null;
  label: string;
}

/** The Always allowed list: one row per chat and area. Empty while loading, and on a server without the setting. */
export function useAllowances(): {
  rows: readonly AllowanceRow[];
  error: Error | null;
  remove(row: AllowanceRow): Promise<void>;
} {
  const lacks = useServerLacks('sensitive-allowances');
  const [rows, setRows] = useState<readonly AllowanceRow[]>([]);
  const [error, setError] = useState<Error | null>(null);
  useEffect(() => {
    if (lacks) return;
    let shown = true;
    api.permissionAllowances().then(
      ({ allowances }) => {
        if (!shown) return;
        setError(null);
        setRows(
          allowances.flatMap(({ chatId, name, areas }) =>
            areas.map((area) => ({
              chatId,
              area,
              chat: name ?? null,
              label: AREA_LABELS[area],
            })),
          ),
        );
      },
      (e: Error) => shown && setError(e),
    );
    return () => {
      shown = false;
    };
  }, [lacks]);
  const remove = useCallback(async ({ chatId, area }: AllowanceRow): Promise<void> => {
    try {
      await api.removePermissionAllowance(chatId, area);
      setRows((held) => held.filter((r) => r.chatId !== chatId || r.area !== area));
    } catch (e) {
      reportSettingsRefusal('Always allowed', e);
    }
  }, []);
  return { rows: lacks ? [] : rows, error: lacks ? null : error, remove };
}
