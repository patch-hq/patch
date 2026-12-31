// The MCP apps the person has let send their messages by themselves, on this device (spec/14 § MCP Apps).

const KEY = 'patch.appsThatSend.v1';

const nameOf = (hostId: string, server: string): string => JSON.stringify([hostId, server]);

function kept(): string[] {
  const raw = localStorage.getItem(KEY);
  return raw === null ? [] : (JSON.parse(raw) as string[]);
}

export const appMaySend = (hostId: string, server: string): boolean =>
  kept().includes(nameOf(hostId, server));

export function letAppSend(hostId: string, server: string, may: boolean): void {
  const name = nameOf(hostId, server);
  const others = kept().filter((n) => n !== name);
  localStorage.setItem(KEY, JSON.stringify(may ? [...others, name] : others));
}
