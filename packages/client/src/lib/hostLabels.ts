// How a host's machine reads in Settings → Hosts and in the Files host list.

export const PLATFORM_LABEL: Record<string, string> = {
  darwin: 'macOS',
  linux: 'Linux',
  win32: 'Windows',
};

const ARCH_LABEL: Record<string, Record<string, string>> = {
  darwin: { arm64: 'Apple Silicon', x64: 'Intel' },
};

export function platformLabel(platform: string): string {
  return PLATFORM_LABEL[platform] ?? platform;
}

export function archLabel(platform: string, arch: string): string {
  return ARCH_LABEL[platform]?.[arch] ?? arch;
}

/** When a host was last heard from: the time today, the date and time before that. */
export function sinceLabel(at: number, now: number = Date.now()): string {
  const when = new Date(at);
  const time = when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return new Date(now).toDateString() === when.toDateString()
    ? time
    : `${when.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`;
}
