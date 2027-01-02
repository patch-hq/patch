import { providerLabelForModel, type HostChatFacts, type HostChatFactsEvent } from '@patch/wire';
import type { ChatPart } from './context.js';
import { hasOpenDecisions } from './decisions.js';
import type { Waiting } from './runner/trackRunner.js';

export type HostFactsHost = ChatPart<
  'chatLog' | 'turnControl' | 'accounts' | 'sessionTurns' | 'goals',
  'hostId' | 'emit'
>;

/** A chat the host holds nothing for: the server reads one it is not told of the same way. */
function isAtRest(f: HostChatFacts): boolean {
  return (
    f.turns.length === 0 &&
    f.requests.length === 0 &&
    f.pending === 0 &&
    f.owed === null &&
    f.waitingForConnection !== true &&
    f.retrying === null &&
    !f.declaredQuestion &&
    f.failed === null
  );
}

/** A wait for the provider to answer again, and when the owner will look. */
function retryingOf(
  wait: Waiting | undefined,
  model: string | undefined,
): HostChatFacts['retrying'] {
  if (wait?.reason.kind !== 'outage') return null;
  return {
    cause: 'outage',
    provider: wait.reason.server ? 'the Patch server' : providerLabelForModel(model),
    ...(wait.until !== undefined ? { retryAt: wait.until } : {}),
    attempt: wait.reason.attempt,
    // The server not handing over a credential reads as not reached, whether or not it answers a look.
    ...(wait.reason.unreachable || wait.reason.server ? { unreachable: true } : {}),
  };
}

/** What a turn owed on a limit (or a sign-in) shows. */
function owedOf(wait: Waiting | undefined): HostChatFacts['owed'] {
  const { reason } = wait ?? {};
  if (reason?.kind === 'limit')
    return {
      ...reason.limit,
      next: 'resume_at_reset',
      ...(wait!.until !== undefined ? { resumeAt: wait!.until } : {}),
    };
  if (reason?.kind === 'signedOut')
    return { scope: 'unknown', message: reason.text, next: 'resume_at_reset' };
  return null;
}

/**
 * What this host holds for each chat that decides its status (spec/12 § Chat
 * status), stated whole from its own records and sent to the server only when
 * it changes.
 */
export class HostFacts {
  /** The facts last sent for each chat, as JSON, so only a change is sent again. */
  private readonly sent = new Map<string, string>();

  constructor(private readonly host: HostFactsHost) {}

  /** Tell the server a chat's facts when they differ from what it was last told (or `again`). */
  emit(chatId: string, again = false): void {
    const facts = this.of(chatId);
    if (!facts) return;
    const json = JSON.stringify(facts);
    if (!again && this.sent.get(chatId) === json) return;
    this.sent.set(chatId, json);
    this.host.opts.emit({ type: 'host.chat_facts', hostId: this.host.opts.hostId, chats: [facts] });
  }

  /** The facts of every chat this host holds work for, on attach: a chat not named is at rest. */
  snapshot(): HostChatFactsEvent {
    this.sent.clear();
    const chats: HostChatFacts[] = [];
    for (const { chatId } of this.host.chatState.list()) {
      const facts = this.of(chatId);
      if (!facts || isAtRest(facts)) continue;
      this.sent.set(chatId, JSON.stringify(facts));
      chats.push(facts);
    }
    return { type: 'host.chat_facts', hostId: this.host.opts.hostId, chats, complete: true };
  }

  private oldestToolInFlight(chatId: string): number | null {
    const started = [...(this.host.turnControl.runOf(chatId)?.toolsInFlight.values() ?? [])];
    return started.length > 0 ? Math.min(...started) : null;
  }

  private of(chatId: string): HostChatFacts | undefined {
    const { chatState, chatLog, turnControl, sessionTurns } = this.host;
    const s = chatState.get(chatId);
    if (!s) return undefined;
    const requests = turnControl.blockers(chatId).map((b) => ({
      id: b.id,
      kind: b.kind,
      question: b.kind === 'question',
      ...(b.message !== undefined ? { message: b.message } : {}),
      ...(b.label !== undefined ? { label: b.label } : {}),
    }));
    const lastEnd = turnControl.lastEnd(chatId);
    const judge = this.host.goals.reviewing(chatId);
    // A goal whose review is held up is paused for the same reason its own turn would be.
    const wait =
      sessionTurns.waitOf(chatId) ?? (judge === undefined ? undefined : sessionTurns.waitOf(judge));
    return {
      chatId,
      turns: chatLog.openTurns(chatId),
      requests,
      lastEnd:
        lastEnd?.turnId !== undefined
          ? {
              turnId: lastEnd.turnId,
              cause: lastEnd.cause,
              ...(lastEnd.stoppedBy !== undefined ? { stoppedBy: lastEnd.stoppedBy } : {}),
            }
          : null,
      // A wait that states a fact of its own (a limit, no connection, an outage) is read from that fact; one that does not
      // (the host in a dark wake) is work held, which is running, not rest.
      pending:
        (wait === undefined || wait.reason.kind === 'darkWake') && sessionTurns.owes(chatId)
          ? 1
          : 0,
      owed: owedOf(wait),
      retrying: retryingOf(wait, s.model),
      ...(wait?.reason.kind === 'network' ? { waitingForConnection: true } : {}),
      declaredQuestion: hasOpenDecisions(s),
      toolSince: this.oldestToolInFlight(chatId),
      failed:
        s.activity === 'errored' && s.lastError
          ? { code: s.lastError.code, message: s.lastError.message }
          : null,
      accountId: this.host.accounts.ranOn.get(chatId) ?? null,
    };
  }
}
