// A WebSocket the tests drive by hand. Installed over the global, it records what the code sends and lets the
// test open, receive on, and close it.

type Handler = (event: unknown) => void;

export class FakeSocket {
  static instances: FakeSocket[] = [];
  static readonly OPEN = 1;
  readyState = 0;
  bufferedAmount = 0;
  readonly sent: string[] = [];
  onopen: Handler | null = null;
  onmessage: Handler | null = null;
  onclose: Handler | null = null;
  onerror: Handler | null = null;

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }

  /** Replace the global WebSocket with this class and forget earlier sockets. */
  static install(): void {
    FakeSocket.instances = [];
    (globalThis as unknown as { WebSocket: typeof FakeSocket }).WebSocket = FakeSocket;
  }

  static get last(): FakeSocket {
    const socket = FakeSocket.instances.at(-1);
    if (!socket) throw new Error('no socket has been opened');
    return socket;
  }

  send(data: string): void {
    this.sent.push(data);
  }

  /** What the code sent, decoded. */
  get frames(): Array<Record<string, unknown> & { type: string }> {
    return this.sent.map((s) => JSON.parse(s) as Record<string, unknown> & { type: string });
  }

  /** The code closing its end: the close event follows, as a real socket's does. */
  close(code?: number, reason?: string): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  receive(payload: unknown): void {
    this.onmessage?.({ data: typeof payload === 'string' ? payload : JSON.stringify(payload) });
  }

  /** The other end hanging up. */
  drop(code = 1006, reason = ''): void {
    this.close(code, reason);
  }
}
