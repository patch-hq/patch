// The accessibility layer on Linux: AT-SPI over D-Bus. Apps publish their windows and controls
// on a dedicated accessibility bus; this walks them (look) and acts on one by ref (act).
//
// A ref is `<bus name><object path>` (`:1.23/org/a11y/atspi/accessible/5`): stable while the
// element exists, and a gone element is `ref_not_found`.

import type { Logger } from 'pino';
import {
  ScreenApp,
  ScreenAction,
  ScreenDriverError,
  ScreenElement,
  ScreenLook,
  ScreenRefNotFoundError,
} from '../driver.js';
import { BusError, unwrap, variant, type BusConn, type BusFactory } from './types.js';

const ACCESSIBLE = 'org.a11y.atspi.Accessible';
const ACTION = 'org.a11y.atspi.Action';
const COMPONENT = 'org.a11y.atspi.Component';
const EDITABLE_TEXT = 'org.a11y.atspi.EditableText';
const TEXT = 'org.a11y.atspi.Text';
const VALUE = 'org.a11y.atspi.Value';
const PROPERTIES = 'org.freedesktop.DBus.Properties';
const REGISTRY = 'org.a11y.atspi.Registry';
const ROOT_PATH = '/org/a11y/atspi/accessible/root';
const NULL_PATH = '/org/a11y/atspi/null';

const STATE = {
  ACTIVE: 1,
  ENABLED: 8,
  FOCUSED: 12,
  SENSITIVE: 24,
  SHOWING: 25,
  VISIBLE: 30,
  DEFUNCT: 6,
} as const;

const ROLE = {
  ALERT: 2,
  DIALOG: 16,
  FILE_CHOOSER: 19,
  FRAME: 23,
  PASSWORD_TEXT: 40,
  TEXT: 61,
  WINDOW: 69,
  ENTRY: 79,
  DOCUMENT_FRAME: 82,
} as const;
const WINDOW_ROLES = new Set<number>([
  ROLE.ALERT,
  ROLE.DIALOG,
  ROLE.FILE_CHOOSER,
  ROLE.FRAME,
  ROLE.WINDOW,
]);
const TEXT_ROLES = new Set<number>([
  ROLE.TEXT,
  ROLE.ENTRY,
  ROLE.DOCUMENT_FRAME,
  94,
  95,
  96,
  92,
  93,
]);
/** Most characters of one control's text value kept in a look. */
const MAX_VALUE_CHARS = 500;
/** Elements visited in one look, whatever maxChars says, so a runaway tree ends. */
const MAX_NODES = 20_000;

/** Where an element lives. */
interface Node {
  bus: string;
  path: string;
}

type Address = [string, string];

function refOf(n: Node): string {
  return `${n.bus}${n.path}`;
}

function parseRef(ref: string): Node {
  const i = ref.indexOf('/');
  if (i <= 0 || !ref.startsWith(':')) throw new ScreenRefNotFoundError(ref);
  return { bus: ref.slice(0, i), path: ref.slice(i) };
}

function stateSet(bits: unknown): (n: number) => boolean {
  const words = Array.isArray(bits) ? (bits as number[]) : [];
  return (n) => (((words[n >> 5] ?? 0) >>> (n & 31)) & 1) === 1;
}

function roleLabel(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, '-');
}

function isGone(err: unknown): boolean {
  if (!(err instanceof BusError)) return false;
  return /UnknownObject|ServiceUnknown|NameHasNoOwner|UnknownMethod|InvalidArgs|NoReply|Disconnected|UnknownInterface|UnknownProperty/.test(
    err.errorName,
  );
}

interface Described {
  node: Node;
  role: number;
  roleName: string;
  name: string;
  states: (n: number) => boolean;
  interfaces: string[];
  children: Address[];
}

export class AtspiClient {
  private conn: BusConn | undefined;
  private connecting: Promise<BusConn> | undefined;

  constructor(
    private readonly buses: BusFactory,
    private readonly logger: Logger,
  ) {}

  /** The accessibility bus, connected on first use and again after it drops. */
  private async bus(): Promise<BusConn> {
    if (this.conn) return this.conn;
    this.connecting ??= (async () => {
      const session = await this.buses.session();
      try {
        // Toolkits only publish their trees once the session says accessibility is on.
        const enabled = unwrap(
          (
            await session.call({
              destination: 'org.a11y.Bus',
              path: '/org/a11y/bus',
              iface: PROPERTIES,
              member: 'Get',
              signature: 'ss',
              body: ['org.a11y.Status', 'IsEnabled'],
            })
          )[0],
        );
        if (enabled !== true) {
          this.logger.info('turning on the session accessibility flag (org.a11y.Status.IsEnabled)');
          await session.call({
            destination: 'org.a11y.Bus',
            path: '/org/a11y/bus',
            iface: PROPERTIES,
            member: 'Set',
            signature: 'ssv',
            body: ['org.a11y.Status', 'IsEnabled', variant('b', true)],
          });
        }
        const address = (
          await session.call({
            destination: 'org.a11y.Bus',
            path: '/org/a11y/bus',
            iface: 'org.a11y.Bus',
            member: 'GetAddress',
          })
        )[0];
        if (typeof address !== 'string' || address === '')
          throw new Error('org.a11y.Bus returned no address');
        return await this.buses.address(address);
      } finally {
        session.close();
      }
    })();
    try {
      this.conn = await this.connecting;
      return this.conn;
    } finally {
      this.connecting = undefined;
    }
  }

  private drop(): void {
    this.conn?.close();
    this.conn = undefined;
  }

  close(): void {
    this.drop();
  }

  /** Throws when the accessibility bus cannot be reached (the caller reports `blocked: atspi`). */
  async ensure(): Promise<void> {
    try {
      const bus = await this.bus();
      await this.call(bus, { bus: REGISTRY, path: ROOT_PATH }, ACCESSIBLE, 'GetChildCount').catch(
        async () => {
          await this.children(bus, { bus: REGISTRY, path: ROOT_PATH });
        },
      );
    } catch (err) {
      this.drop();
      throw err;
    }
  }

  private async call(
    bus: BusConn,
    n: Node,
    iface: string,
    member: string,
    signature?: string,
    body?: unknown[],
  ): Promise<unknown[]> {
    return bus.call({
      destination: n.bus,
      path: n.path,
      iface,
      member,
      ...(signature ? { signature } : {}),
      ...(body ? { body } : {}),
    });
  }

  private async prop(bus: BusConn, n: Node, iface: string, name: string): Promise<unknown> {
    const r = await this.call(bus, n, PROPERTIES, 'Get', 'ss', [iface, name]);
    return unwrap(r[0]);
  }

  private async children(bus: BusConn, n: Node): Promise<Address[]> {
    const r = await this.call(bus, n, ACCESSIBLE, 'GetChildren');
    return ((r[0] as Address[] | undefined) ?? []).filter((c) => c[1] !== NULL_PATH);
  }

  private async describe(bus: BusConn, node: Node): Promise<Described> {
    const [role, roleName, states, name, interfaces, children] = await Promise.all([
      this.call(bus, node, ACCESSIBLE, 'GetRole'),
      this.call(bus, node, ACCESSIBLE, 'GetRoleName'),
      this.call(bus, node, ACCESSIBLE, 'GetState'),
      this.prop(bus, node, ACCESSIBLE, 'Name'),
      this.call(bus, node, ACCESSIBLE, 'GetInterfaces'),
      this.children(bus, node),
    ]);
    return {
      node,
      role: Number(role[0]),
      roleName: String(roleName[0] ?? ''),
      name: typeof name === 'string' ? name : '',
      states: stateSet(states[0]),
      interfaces: (interfaces[0] as string[] | undefined) ?? [],
      children,
    };
  }

  private async valueOf(bus: BusConn, d: Described): Promise<string | undefined> {
    if (d.role === ROLE.PASSWORD_TEXT) return '[redacted]';
    try {
      if (
        d.interfaces.includes(TEXT) &&
        (TEXT_ROLES.has(d.role) || d.interfaces.includes(EDITABLE_TEXT))
      ) {
        const count = Number(await this.prop(bus, d.node, TEXT, 'CharacterCount'));
        if (count === 0) return '';
        const end = Math.min(count, MAX_VALUE_CHARS);
        const text = (await this.call(bus, d.node, TEXT, 'GetText', 'ii', [0, end]))[0];
        return typeof text === 'string' ? text + (count > end ? '…' : '') : undefined;
      }
      if (d.interfaces.includes(VALUE)) {
        const v = await this.prop(bus, d.node, VALUE, 'CurrentValue');
        return typeof v === 'number' ? String(v) : undefined;
      }
    } catch (err) {
      if (!isGone(err)) throw err;
    }
    return undefined;
  }

  private async element(bus: BusConn, d: Described, depth: number): Promise<ScreenElement> {
    const value = await this.valueOf(bus, d);
    return {
      ref: refOf(d.node),
      role: roleLabel(d.roleName) || `role-${d.role}`,
      ...(d.name ? { name: d.name } : {}),
      ...(value !== undefined ? { value } : {}),
      enabled: d.states(STATE.ENABLED) || d.states(STATE.SENSITIVE),
      focused: d.states(STATE.FOCUSED),
      depth,
    };
  }

  /** The running applications, their window counts, and which has the active window. */
  async apps(): Promise<ScreenApp[]> {
    const bus = await this.bus();
    try {
      const apps = await this.children(bus, { bus: REGISTRY, path: ROOT_PATH });
      const out = await Promise.all(apps.map((a) => this.appSummary(bus, a)));
      return out.filter((a): a is ScreenApp => a !== undefined);
    } catch (err) {
      this.drop();
      throw err;
    }
  }

  private async appSummary(bus: BusConn, addr: Address): Promise<ScreenApp | undefined> {
    const node: Node = { bus: addr[0], path: addr[1] };
    try {
      const [name, kids] = await Promise.all([
        this.prop(bus, node, ACCESSIBLE, 'Name'),
        this.children(bus, node),
      ]);
      let windows = 0;
      let front = false;
      const wins = await Promise.all(
        kids.map(async (k) => {
          try {
            const kn: Node = { bus: k[0], path: k[1] };
            const [role, state] = await Promise.all([
              this.call(bus, kn, ACCESSIBLE, 'GetRole'),
              this.call(bus, kn, ACCESSIBLE, 'GetState'),
            ]);
            return WINDOW_ROLES.has(Number(role[0])) ? stateSet(state[0]) : undefined;
          } catch (err) {
            if (isGone(err)) return undefined;
            throw err;
          }
        }),
      );
      for (const s of wins) {
        if (!s) continue;
        windows += 1;
        if (s(STATE.ACTIVE)) front = true;
      }
      if (typeof name !== 'string' || name === '') return undefined;
      const pid = await this.pidOf(bus, addr[0]);
      return { name, pid, windows, ...(front ? { front: true } : {}) };
    } catch (err) {
      if (isGone(err)) {
        this.logger.debug(
          { app: addr[0], err: String(err) },
          'accessibility app went away mid-list',
        );
        return undefined;
      }
      throw err;
    }
  }

  /** The process whose control `ref` is; 0 when the bus cannot say. */
  async processOf(ref: string): Promise<number> {
    return this.pidOf(await this.bus(), parseRef(ref).bus);
  }

  private async pidOf(bus: BusConn, name: string): Promise<number> {
    try {
      const r = await bus.call({
        destination: 'org.freedesktop.DBus',
        path: '/org/freedesktop/DBus',
        iface: 'org.freedesktop.DBus',
        member: 'GetConnectionUnixProcessID',
        signature: 's',
        body: [name],
      });
      return Number(r[0]);
    } catch (err) {
      this.logger.debug({ name, err: String(err) }, "cannot read an accessibility app's pid");
      return 0;
    }
  }

  async look(opts: { app?: string; maxChars: number }): Promise<ScreenLook> {
    const bus = await this.bus();
    try {
      const apps = await this.children(bus, { bus: REGISTRY, path: ROOT_PATH });
      const named = await Promise.all(
        apps.map(async (a) => {
          try {
            const n = await this.prop(bus, { bus: a[0], path: a[1] }, ACCESSIBLE, 'Name');
            return { addr: a, name: typeof n === 'string' ? n : '' };
          } catch (err) {
            if (isGone(err)) return { addr: a, name: '' };
            throw err;
          }
        }),
      );
      const live = named.filter((a) => a.name !== '');
      let chosen: (typeof live)[number] | undefined;
      if (opts.app !== undefined) {
        const want = opts.app.toLowerCase();
        chosen =
          live.find((a) => a.name.toLowerCase() === want) ??
          live.find((a) => a.name.toLowerCase().includes(want));
        if (!chosen) {
          throw new ScreenDriverError(
            `no app named "${opts.app}" is publishing accessibility; running apps: ${live.map((a) => a.name).join(', ') || 'none'}`,
          );
        }
      } else {
        const summaries = await this.apps();
        const front = summaries.find((a) => a.front);
        if (!front) {
          throw new ScreenDriverError(
            `no app has the active window; name one with app (running apps: ${live.map((a) => a.name).join(', ') || 'none'})`,
          );
        }
        chosen = live.find((a) => a.name === front.name);
      }
      if (!chosen) throw new ScreenDriverError('the front app went away before it could be read');
      const root: Node = { bus: chosen.addr[0], path: chosen.addr[1] };
      const kids = await this.children(bus, root);
      const elements: ScreenElement[] = [];
      const budget = { chars: 0, nodes: 0, truncated: false };
      for (const k of kids) {
        if (budget.truncated) break;
        await this.walk(bus, { bus: k[0], path: k[1] }, 0, true, opts.maxChars, elements, budget);
      }
      return { app: chosen.name, elements, truncated: budget.truncated };
    } catch (err) {
      if (!(err instanceof ScreenDriverError)) this.drop();
      throw err;
    }
  }

  private async walk(
    bus: BusConn,
    node: Node,
    depth: number,
    top: boolean,
    maxChars: number,
    out: ScreenElement[],
    budget: { chars: number; nodes: number; truncated: boolean },
  ): Promise<void> {
    if (budget.truncated) return;
    if (budget.nodes >= MAX_NODES) {
      budget.truncated = true;
      return;
    }
    budget.nodes += 1;
    let d: Described;
    try {
      d = await this.describe(bus, node);
    } catch (err) {
      if (isGone(err)) return;
      throw err;
    }
    if (d.states(STATE.DEFUNCT)) return;
    if (!top && !d.states(STATE.SHOWING) && !d.states(STATE.VISIBLE)) return;
    const el = await this.element(bus, d, depth);
    const size = JSON.stringify(el).length + 1;
    if (budget.chars + size > maxChars) {
      budget.truncated = true;
      return;
    }
    budget.chars += size;
    out.push(el);
    for (const c of d.children) {
      if (budget.truncated) return;
      await this.walk(bus, { bus: c[0], path: c[1] }, depth + 1, false, maxChars, out, budget);
    }
  }

  async act(ref: string, action: ScreenAction, value?: string): Promise<ScreenElement> {
    const node = parseRef(ref);
    const bus = await this.bus();
    let d: Described;
    try {
      d = await this.describe(bus, node);
      if (d.states(STATE.DEFUNCT)) throw new ScreenRefNotFoundError(ref);
    } catch (err) {
      if (err instanceof ScreenRefNotFoundError) throw err;
      if (isGone(err)) throw new ScreenRefNotFoundError(ref);
      this.drop();
      throw err;
    }
    switch (action) {
      case 'press':
        await this.doAction(
          bus,
          d,
          /^(click|press|activate|toggle|check|uncheck|select|open|jump|invoke)/i,
        );
        break;
      case 'show_menu':
        await this.doAction(bus, d, /menu|popup|context/i);
        break;
      case 'focus':
        await this.grabFocus(bus, d);
        break;
      case 'raise':
        await this.raise(bus, d);
        break;
      case 'set_value':
        await this.setValue(bus, d, value);
        break;
    }
    const before = await this.element(bus, d, 0);
    try {
      return await this.element(bus, await this.describe(bus, node), 0);
    } catch (err) {
      // The action worked and took the control with it (a dialog button closes its dialog).
      if (isGone(err)) return before;
      throw err;
    }
  }

  private async doAction(bus: BusConn, d: Described, want: RegExp): Promise<void> {
    if (!d.interfaces.includes(ACTION)) {
      throw new ScreenDriverError(
        `this ${roleLabel(d.roleName)} offers no action to take; focus it and use patch_screen_keys, or use the screen`,
      );
    }
    const n = Number(await this.prop(bus, d.node, ACTION, 'NActions'));
    const names: string[] = [];
    for (let i = 0; i < n; i++) {
      names.push(String((await this.call(bus, d.node, ACTION, 'GetName', 'i', [i]))[0] ?? ''));
    }
    const idx = names.findIndex((x) => want.test(x));
    // A press with no obviously named action takes the control's first (default) one.
    const pick = idx >= 0 ? idx : want.source.includes('menu') || n === 0 ? -1 : 0;
    if (pick < 0) {
      throw new ScreenDriverError(
        `this ${roleLabel(d.roleName)} has no matching action (it offers: ${names.join(', ') || 'none'})`,
      );
    }
    const ok = (await this.call(bus, d.node, ACTION, 'DoAction', 'i', [pick]))[0];
    if (ok !== true) throw new ScreenDriverError(`the app refused the "${names[pick]}" action`);
  }

  private async grabFocus(bus: BusConn, d: Described): Promise<void> {
    if (!d.interfaces.includes(COMPONENT)) {
      throw new ScreenDriverError(`this ${roleLabel(d.roleName)} cannot take focus`);
    }
    const ok = (await this.call(bus, d.node, COMPONENT, 'GrabFocus'))[0];
    if (ok !== true) throw new ScreenDriverError('the app did not give this control focus');
  }

  private async raise(bus: BusConn, d: Described): Promise<void> {
    let cur: Described | undefined = d;
    for (let i = 0; i < 64 && cur && !WINDOW_ROLES.has(cur.role); i++) {
      const parent = (await this.prop(bus, cur.node, ACCESSIBLE, 'Parent')) as Address | undefined;
      if (!parent || parent[1] === NULL_PATH || parent[1] === ROOT_PATH) {
        cur = undefined;
        break;
      }
      cur = await this.describe(bus, { bus: parent[0], path: parent[1] });
    }
    if (!cur)
      throw new ScreenDriverError(
        'this control is not inside a window, so there is nothing to raise',
      );
    if (cur.interfaces.includes(COMPONENT)) {
      const ok = (await this.call(bus, cur.node, COMPONENT, 'GrabFocus'))[0];
      if (ok === true) return;
    }
    throw new ScreenDriverError(
      'the window did not come to the front: the desktop does not let apps raise windows this way; open it with patch_screen_open or click it',
    );
  }

  private async setValue(bus: BusConn, d: Described, value: string | undefined): Promise<void> {
    if (value === undefined) throw new ScreenDriverError('set_value needs a value');
    if (d.role === ROLE.PASSWORD_TEXT && !d.interfaces.includes(EDITABLE_TEXT)) {
      throw new ScreenDriverError('this field cannot be set');
    }
    if (d.interfaces.includes(EDITABLE_TEXT)) {
      const ok = (await this.call(bus, d.node, EDITABLE_TEXT, 'SetTextContents', 's', [value]))[0];
      if (ok !== true) throw new ScreenDriverError('the app refused the new text');
      return;
    }
    if (d.interfaces.includes(VALUE)) {
      const num = Number(value);
      if (!Number.isFinite(num))
        throw new ScreenDriverError(`"${value}" is not a number, and this control takes one`);
      await this.call(bus, d.node, PROPERTIES, 'Set', 'ssv', [
        VALUE,
        'CurrentValue',
        variant('d', num),
      ]);
      return;
    }
    throw new ScreenDriverError(`this ${roleLabel(d.roleName)} has no value to set`);
  }
}
