// The real D-Bus seam, over dbus-next (pure JS, so the host's esbuild bundle can carry it).

import dbus, { Message, type MessageBus } from 'dbus-next';
import {
  BusError,
  type BusCall,
  type BusConn,
  type BusFactory,
  type BusSignalRule,
} from './types.js';

const SIGNAL = 4;
const DEFAULT_TIMEOUT_MS = 10_000;

class RealConn implements BusConn {
  private readonly subs = new Set<(msg: Message) => void>();

  constructor(
    private readonly bus: MessageBus,
    readonly uniqueName: string,
  ) {
    bus.on('message', (msg: Message) => {
      if (msg.type === SIGNAL) for (const s of this.subs) s(msg);
    });
  }

  async call(call: BusCall, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<unknown[]> {
    const msg = new Message({
      type: 1,
      destination: call.destination,
      path: call.path,
      interface: call.iface,
      member: call.member,
      ...(call.signature !== undefined ? { signature: call.signature } : {}),
      ...(call.body !== undefined ? { body: call.body } : {}),
    });
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new BusError(
              'org.freedesktop.DBus.Error.NoReply',
              `${call.iface}.${call.member} on ${call.destination} did not answer in ${timeoutMs} ms`,
            ),
          ),
        timeoutMs,
      );
    });
    try {
      const reply = await Promise.race([this.bus.call(msg), timeout]);
      return (reply?.body as unknown[] | undefined) ?? [];
    } catch (err) {
      const e = err as { type?: string; text?: string; message?: string };
      if (err instanceof BusError) throw err;
      throw new BusError(
        e.type ?? 'org.freedesktop.DBus.Error.Failed',
        e.text ?? e.message ?? String(err),
      );
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async subscribe(
    rule: BusSignalRule,
    cb: (body: unknown[], path: string) => void,
  ): Promise<() => void> {
    const match = [
      `type='signal'`,
      `interface='${rule.iface}'`,
      `member='${rule.member}'`,
      ...(rule.path ? [`path='${rule.path}'`] : []),
      ...(rule.sender ? [`sender='${rule.sender}'`] : []),
    ].join(',');
    const handler = (msg: Message) => {
      if (msg.interface !== rule.iface || msg.member !== rule.member) return;
      if (rule.path && msg.path !== rule.path) return;
      cb(msg.body as unknown[], msg.path);
    };
    this.subs.add(handler);
    try {
      await this.call({
        destination: 'org.freedesktop.DBus',
        path: '/org/freedesktop/DBus',
        iface: 'org.freedesktop.DBus',
        member: 'AddMatch',
        signature: 's',
        body: [match],
      });
    } catch (err) {
      this.subs.delete(handler);
      throw err;
    }
    return () => {
      this.subs.delete(handler);
      this.call({
        destination: 'org.freedesktop.DBus',
        path: '/org/freedesktop/DBus',
        iface: 'org.freedesktop.DBus',
        member: 'RemoveMatch',
        signature: 's',
        body: [match],
      }).catch(() => undefined);
    };
  }

  close(): void {
    try {
      this.bus.disconnect();
    } catch {
      // already gone
    }
  }
}

/**
 * dbus-next reaches `unix:abstract=` and `unix:path=` sockets through the native `usocket`
 * module, which the bundled host does not carry. Node's own sockets reach both (an abstract
 * name is a path starting with NUL on Linux), so each is rewritten to dbus-next's `socket=`.
 */
export function plainSocketAddress(address: string): string {
  return address
    .split(';')
    .map((one) => {
      const m = /^unix:(.*)$/.exec(one);
      if (!m) return one;
      const params = new Map(
        m[1]!.split(',').map((kv) => {
          const i = kv.indexOf('=');
          return [kv.slice(0, i), decodeURIComponent(kv.slice(i + 1))] as const;
        }),
      );
      const abstract = params.get('abstract');
      const path = params.get('path');
      if (abstract !== undefined) return `unix:socket=\u0000${abstract}`;
      if (path !== undefined) return `unix:socket=${path}`;
      return one;
    })
    .join(';');
}

function connect(busAddress: string): Promise<BusConn> {
  return new Promise<BusConn>((resolve, reject) => {
    let bus: MessageBus;
    try {
      bus = dbus.sessionBus({ busAddress: plainSocketAddress(busAddress) });
    } catch (err) {
      reject(err);
      return;
    }
    const fail = (err: unknown) => reject(err instanceof Error ? err : new Error(String(err)));
    bus.once('error', fail);
    bus.once('connect', () => {
      bus.removeListener('error', fail);
      bus.on('error', () => undefined); // a later drop is seen by the next call failing
      resolve(new RealConn(bus, (bus as unknown as { name: string }).name));
    });
  });
}

export function createBusFactory(env: NodeJS.ProcessEnv): BusFactory {
  return {
    session: () => {
      const explicit = env.DBUS_SESSION_BUS_ADDRESS;
      const address =
        explicit ?? (env.XDG_RUNTIME_DIR ? `unix:path=${env.XDG_RUNTIME_DIR}/bus` : undefined);
      if (!address) {
        return Promise.reject(
          new Error(
            "no D-Bus session bus: neither DBUS_SESSION_BUS_ADDRESS nor XDG_RUNTIME_DIR is set in the host's environment",
          ),
        );
      }
      return connect(address);
    },
    address: (address) => connect(address),
  };
}
