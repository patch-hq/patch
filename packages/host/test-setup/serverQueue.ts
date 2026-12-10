// Stands in for the server's message queue in every host test. A host holds no
// queue of its own: a turn it cannot start goes back to the server as
// `host.queue_input`, and the server hands it over again when the host's facts
// say the chat is free, or pulls it into the running turn at a tool boundary.
// The real queue is covered by the server's own tests and the realstack; here
// each Daemon gets this small copy of its rules so a test can send two messages
// and see them run in order.
//
// A test that wants the raw hand-back (what the host emits when it is busy) uses
// `RawDaemon`, the unwrapped class, from `vi.importActual`.

import { vi } from 'vitest';
import { chatInputToSendOptions } from '../src/sendOptions.js';
import { ownsTurn, type ChatInputEvent, type HostChatFacts, type WireEvent } from '@patch/wire';

vi.mock('../src/chatRunner.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/chatRunner.js')>();
  type Options = ConstructorParameters<typeof actual.Daemon>[0];

  class QueueStandIn extends actual.Daemon {
    constructor(opts: Options) {
      const queues = new Map<string, ChatInputEvent[]>();
      const facts = new Map<string, HostChatFacts>();
      const inFlight = new Map<string, string>();
      const free = (f: HostChatFacts | undefined): boolean =>
        f === undefined ||
        (f.turns.length === 0 &&
          f.requests.length === 0 &&
          f.pending === 0 &&
          f.owed === null &&
          !f.retrying &&
          !f.interrupted);
      const told = new Map<string, boolean>();
      let self: actual.Daemon | undefined;

      // What the server tells a host about its queue (`chat.queue_held`): when it changes, and always as the answer to a message sent back.
      const tell = (chatId: string, always = false): void => {
        const held = (queues.get(chatId)?.length ?? 0) > 0 || inFlight.has(chatId);
        if ((told.get(chatId) ?? false) === held && !always) return;
        told.set(chatId, held);
        setTimeout(() => self!.pending.setQueueHeld([{ chatId, held }], false), 0);
      };

      const release = (chatId: string): void => {
        const queue = queues.get(chatId);
        // A message waiting for a chat blocked in a question answers it: all go over.
        if (queue?.length && facts.get(chatId)?.requests.some((r) => r.question)) {
          for (const next of queue.splice(0)) {
            setTimeout(() => {
              self!.pump.sendInput(chatInputToSendOptions(next)).catch(() => undefined);
            }, 0);
          }
          return;
        }
        if (!queue?.length || inFlight.has(chatId) || !free(facts.get(chatId))) return;
        const next = queue.shift()!;
        inFlight.set(chatId, next.localId);
        setTimeout(() => {
          self!.pump.sendInput(chatInputToSendOptions(next)).catch(() => undefined);
        }, 0);
      };

      const emit = (event: WireEvent): void => {
        opts.emit(event);
        if (event.type === 'host.queue_input') {
          const { chatId, localId } = event.event;
          const queue = queues.get(chatId) ?? [];
          const at = queue.findIndex((q) => q.localId === localId);
          if (at >= 0) queue[at] = event.event;
          else if (inFlight.get(chatId) === localId) queue.unshift(event.event);
          else queue.push(event.event);
          queues.set(chatId, queue);
          if (inFlight.get(chatId) === localId) inFlight.delete(chatId);
          tell(chatId, true);
        } else if (event.type === 'host.chat_facts') {
          for (const c of event.chats) {
            facts.set(c.chatId, c);
            setTimeout(() => release(c.chatId), 0);
          }
          if (event.complete) {
            for (const known of [...facts.keys()]) {
              if (!event.chats.some((c) => c.chatId === known)) facts.delete(known);
            }
          }
        } else if (event.type === 'chat.state' && event.status && event.status !== 'active') {
          // The server drops what it holds for a chat that is archived or deleted.
          queues.delete(event.chatId);
          inFlight.delete(event.chatId);
          tell(event.chatId);
        } else if (event.type === 'chat.input_ack') {
          if (inFlight.get(event.chatId) === event.localId) inFlight.delete(event.chatId);
          tell(event.chatId);
        } else if (event.type === 'chat.error' && event.rejectedLocalId !== undefined) {
          if (inFlight.get(event.chatId) === event.rejectedLocalId) inFlight.delete(event.chatId);
          tell(event.chatId);
        }
      };

      // What the server hands over at a tool boundary: the leading plain messages.
      const pullQueued = async (chatId: string): Promise<ChatInputEvent[]> => {
        const queue = queues.get(chatId) ?? [];
        const taken: ChatInputEvent[] = [];
        while (queue.length > 0 && !ownsTurn(queue[0]!)) taken.push(queue.shift()!);
        tell(chatId);
        return taken;
      };

      super({ ...opts, emit, pullQueued: opts.pullQueued ?? pullQueued });
      self = this;
    }
  }

  return { ...actual, RawDaemon: actual.Daemon, Daemon: QueueStandIn };
});
