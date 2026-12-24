// jsdom has no Web Locks. This holds exclusive named locks in one process, as one browser does across its tabs:
// `request` with `ifAvailable` answers null while another holder has the name, and a lock is released when its callback's promise settles.

const held = new Set<string>();

/** Every holder is gone, as when the pages that held the locks have died. */
export function dropAllLocks(): void {
  held.clear();
}

export function installWebLocksFake(): void {
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      async request(
        name: string,
        options: { ifAvailable?: boolean },
        callback: (lock: { name: string } | null) => unknown,
      ): Promise<unknown> {
        if (held.has(name)) {
          if (options.ifAvailable) return callback(null);
          throw new Error('the fake holds no queue: ask with ifAvailable');
        }
        held.add(name);
        try {
          return await callback({ name });
        } finally {
          held.delete(name);
        }
      },
      async query() {
        return { held: [...held].map((name) => ({ name })) };
      },
    },
  });
}
