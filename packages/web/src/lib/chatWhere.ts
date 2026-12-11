import { folderLabel } from './folderLabel.js';

/** Where a chat runs, "folder · host": the same folder on two hosts is two different directories. */
export function chatWhere(folder: string, host: string, special: boolean): string {
  return [special ? null : folderLabel(folder), special || host === '' ? null : host]
    .filter((p): p is string => p !== null)
    .join(' · ');
}
