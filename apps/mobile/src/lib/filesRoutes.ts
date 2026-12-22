// The Files screens' routes (spec/15 § Files). Each takes the host and an absolute path.

export function folderRoute(hostId: string, path: string) {
  return { pathname: '/files/folder' as const, params: { hostId, path } };
}

export function fileRoute(hostId: string, path: string, line?: number) {
  return {
    pathname: '/files/file' as const,
    params: line === undefined ? { hostId, path } : { hostId, path, line: String(line) },
  };
}
