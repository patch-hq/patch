// The Pads whose page has loaded on this device. Offline, only these have anything to show; the rest wait for the link.

const KEY = 'patch.pads.opened.v1';

function read(): string[] {
  const raw = window.localStorage.getItem(KEY);
  return raw === null ? [] : (JSON.parse(raw) as string[]);
}

export const hasOpenedPad = (padId: string): boolean => read().includes(padId);

export function markPadOpened(padId: string): void {
  const ids = read();
  if (!ids.includes(padId)) window.localStorage.setItem(KEY, JSON.stringify([...ids, padId]));
}

export const forgetOpenedPads = (): void => window.localStorage.removeItem(KEY);
