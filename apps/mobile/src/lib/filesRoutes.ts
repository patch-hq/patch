// The Files screens' routes (spec/15 § Files). Each takes the host and an absolute path.

export function folderRoute(hostId: string, path: string) {
  return { pathname: '/files/folder' as const, params: { hostId, path } };
}

/** Where to open a file: a 1-based line, or text to find (the first line holding it). */
export interface FileAt {
  line?: number;
  find?: string;
}

export function fileRoute(hostId: string, path: string, at: FileAt = {}) {
  return {
    pathname: '/files/file' as const,
    params: {
      hostId,
      path,
      ...(at.line !== undefined && { line: String(at.line) }),
      ...(at.find !== undefined && { find: at.find }),
    },
  };
}
