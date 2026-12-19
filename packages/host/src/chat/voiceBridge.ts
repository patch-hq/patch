import { callNoteLine } from '@patch/wire';
import type { ChatPermissionRequestEvent, ChatVoiceHandoffEvent, WireEvent } from '@patch/wire';
import type { StartFacts, StartMessage } from '../audio/voiceAgent.js';
import { noteFor } from '../notes.js';
import { readTrack } from '../readTrack.js';
import type { ChatPart } from './context.js';
import { ChatNotFoundError } from './errors.js';
import { openGoalTitle } from './goalSet.js';

export type VoiceHost = ChatPart<'chatLog' | 'permissions'>;

/** A spoken message's `[voice • …]` / `[voice hand-off • …]` tag, removed. */
export function stripVoiceTag(text: string): string {
  return text.replace(/^\[voice(?: hand-off)?(?: •[^\]]*)?\]\s*/, '');
}

/** What a pending permission request asks the user: its questions, or whether a tool may run. */
function askedBy(ev: ChatPermissionRequestEvent): string[] {
  const args = ev.request.args as { questions?: Array<{ question?: unknown }> } | undefined;
  const asked = (args?.questions ?? []).flatMap((q) =>
    typeof q.question === 'string' && q.question !== '' ? [q.question] : [],
  );
  if (asked.length > 0) return asked;
  const why = ev.request.description ? `: ${ev.request.description}` : '';
  return [`May it run ${ev.request.tool}${why}?`];
}

type Role = 'user' | 'assistant';

const isSpoken = (
  e: WireEvent,
): e is Extract<WireEvent, { type: 'chat.message' }> & { role: Role } =>
  e.type === 'chat.message' && (e.role === 'user' || e.role === 'assistant');

/**
 * Where a fast voice (Gemini Live / OpenAI Realtime) meets the chat: what it
 * says is written into the timeline (spec/07 § Keeping voice and text as one
 * conversation), the chat is read back to it, and what it said without the
 * agent running is owed to the agent's next turn.
 */
export class VoiceBridge {
  /** Exchanges the agent has not seen, in order; taken by `consume` when its next turn is accepted. */
  private readonly owed = new Map<
    string,
    Array<{ role: Role | 'call'; text: string; seq: number }>
  >();
  /** The spoken messages the current turn's `Voice conversation` note carries, so a `Handoff` note on the same turn does not quote them again. */
  private readonly inNote = new Map<string, Set<number>>();

  constructor(private readonly host: VoiceHost) {}

  /** Seqs the current turn's `Voice conversation` note already carries. */
  noteSeqs(chatId: string): ReadonlySet<number> | undefined {
    return this.inNote.get(chatId);
  }

  /** Write one spoken message into the timeline with no agent turn; returns its seq. A reply still being spoken is changed later by `updateMessage` at that seq. */
  recordMessage(req: {
    chatId: string;
    role: Role;
    content: string;
    /** The words of a reply that follow `content` and were never said; display only. */
    unspoken?: string;
    /** When it was said; now when absent. A later update keeps this time. */
    createdAt?: number;
    /** False for a line the agent is about to be given itself (a hand-off), so it is not also owed as a note. */
    owed?: boolean;
  }): number {
    const seq = this.emit(req.chatId, (s) =>
      this.message(req, s, req.createdAt ?? this.host.now()),
    );
    if (req.owed === false) return seq;
    const list = this.owed.get(req.chatId) ?? [];
    list.push({ role: req.role, text: stripVoiceTag(req.content), seq });
    this.owed.set(req.chatId, list);
    return seq;
  }

  /** Change a spoken message in place at its own seq. A line the agent has already been given stays as it was. */
  updateMessage(req: {
    chatId: string;
    role: Role;
    seq: number;
    content: string;
    unspoken?: string;
    createdAt: number;
  }): void {
    this.requireChat(req.chatId);
    this.host.events.emit(this.message(req, req.seq, req.createdAt));
    const owed = this.owed.get(req.chatId)?.find((o) => o.seq === req.seq);
    if (owed) owed.text = stripVoiceTag(req.content);
  }

  /**
   * A quiet `[call]` line in the chat: the call summary, or a hand-off marker. With `owed` the
   * agent is also told it, with its next turn, as the exchanges it has not seen are.
   */
  recordCallNote(chatId: string, line: string, opts: { owed?: boolean } = {}): void {
    this.requireChat(chatId);
    this.host.events.notice(chatId, `[call] ${line}`, callNoteLine(line));
    if (opts.owed !== true) return;
    const list = this.owed.get(chatId) ?? [];
    // No message of its own is quoted twice by a hand-off note, so it carries no seq.
    list.push({ role: 'call', text: line, seq: -1 });
    this.owed.set(chatId, list);
  }

  /** An answer a call was owed, landing once it has ended (spec/07 § Answers after hang-up). */
  deliverResult(result: { chatId: string; message: string; deviceId?: string }): void {
    this.requireChat(result.chatId);
    this.host.events.emit({ type: 'voice.result', ...result });
  }

  recordHandoff(handoff: Omit<ChatVoiceHandoffEvent, 'type' | 'seq' | 'branchId'>): void {
    this.emit(handoff.chatId, (seq) => ({ type: 'chat.voice_handoff', ...handoff, seq }));
  }

  /** A tool the voice ran through an MCP server, shown as any tool call is. */
  recordToolCall(req: {
    chatId: string;
    callId: string;
    tool: string;
    args: unknown;
    startedAt: number;
  }): void {
    this.emit(req.chatId, (seq) => ({ type: 'chat.tool_call', ...req, seq }));
  }

  recordToolResult(req: {
    chatId: string;
    callId: string;
    tool: string;
    result: string;
    isError: boolean;
  }): void {
    const { isError, ...rest } = req;
    this.emit(req.chatId, (seq) => ({
      type: 'chat.tool_result',
      ...rest,
      ...(isError ? { isError: true } : {}),
      seq,
    }));
  }

  /** What a fast voice is seeded with at session start, newest messages first until `maxChars` is used. */
  context(
    chatId: string,
    opts: { maxChars: number },
  ): {
    name: string | null;
    /** The first thing the user said in the chat, so a call knows how it began. */
    opening: string | null;
    /** The one-line status the host last wrote for the chat, if it has one. */
    status: string | null;
    goal: string | null;
    /** To-dos still to do, in order. */
    openTodos: string[];
    turns: Array<{ role: 'user' | 'model'; text: string }>;
  } {
    const { state, meta, read } = this.track(chatId);
    const spoken = read().flatMap(({ event }) => {
      const e = event as WireEvent;
      if (!isSpoken(e)) return [];
      const text = stripVoiceTag(e.content).trim();
      return text.length > 0 ? [{ role: e.role, text }] : [];
    });
    const turns: Array<{ role: 'user' | 'model'; text: string }> = [];
    let used = 0;
    for (let i = spoken.length - 1; i >= 0; i--) {
      const m = spoken[i]!;
      if (used + m.text.length > opts.maxChars) break;
      used += m.text.length;
      turns.push({ role: m.role === 'assistant' ? 'model' : 'user', text: m.text });
    }
    return {
      name: meta.name ?? null,
      opening: spoken.find((m) => m.role === 'user')?.text ?? null,
      status: state.statusSummary,
      goal: openGoalTitle(meta.goalSet),
      openTodos: state.todos.filter((t) => t.status !== 'completed').map((t) => t.text),
      turns: turns.reverse(),
    };
  }

  /** A call's start context: name, goal, open questions and the last `recent` messages with their times. */
  startFacts(chatId: string, recent: number): StartFacts {
    const { state, meta, read } = this.track(chatId);
    // Read only the tail of the log: a window of the latest seqs, widened until it
    // holds `recent` messages or reaches the start of the chat.
    const high = this.host.chatLog.recordedHighWater(chatId);
    let window = Math.max(64, recent * 8);
    let messages: StartMessage[] = [];
    for (;;) {
      const fromSeq = Math.max(-1, high - window);
      messages = read(fromSeq).flatMap(({ record, event }) => {
        const e = event as WireEvent;
        if (!isSpoken(e)) return [];
        const text = stripVoiceTag(e.content).trim();
        return text.length > 0 ? [{ role: e.role, text, at: record.at }] : [];
      });
      if (fromSeq <= -1 || messages.length >= recent) break;
      window *= 4;
    }
    const questions = this.host.permissions.requestsFor(chatId).flatMap(askedBy);
    if (state.declaredStatus?.kind === 'question') questions.push(state.declaredStatus.text);
    return {
      name: meta.name ?? null,
      goal: openGoalTitle(meta.goalSet),
      openQuestions: questions,
      recent: messages.slice(Math.max(0, messages.length - recent)),
    };
  }

  /** The chat agent's last message and when it was written, from the chat's own record. */
  lastAgentMessage(chatId: string): { text: string; at: number } | null {
    const entries = this.track(chatId).read();
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i]!.event as WireEvent;
      // The voice agent's words are written as tagged assistant messages too; they are not the agent's.
      if (e.type !== 'chat.message' || e.role !== 'assistant' || e.content.startsWith('[voice'))
        continue;
      return { text: e.content, at: entries[i]!.record.at };
    }
    return null;
  }

  /**
   * A call's `look_back`: the messages that best match a few words, by plain
   * keyword count (no model, no cost). Newest first among equals; returned
   * oldest first, each shortened.
   */
  search(chatId: string, query: string, limit = 5): string {
    const terms = [
      ...new Set(
        query
          .toLowerCase()
          .split(/[^\p{L}\p{N}]+/u)
          .filter((w) => w.length >= 3),
      ),
    ];
    if (terms.length === 0) return 'Give a few key words to look for.';
    const hits: Array<{ seq: number; role: string; text: string; score: number }> = [];
    for (const { event } of this.track(chatId).read()) {
      const e = event as WireEvent;
      if (!isSpoken(e)) continue;
      const text = stripVoiceTag(e.content).trim();
      const lower = text.toLowerCase();
      const score = terms.filter((t) => lower.includes(t)).length;
      if (score > 0) hits.push({ seq: e.seq, role: e.role, text, score });
    }
    if (hits.length === 0) return `Nothing in this chat matches "${query}".`;
    hits.sort((a, b) => b.score - a.score || b.seq - a.seq);
    return hits
      .slice(0, limit)
      .sort((a, b) => a.seq - b.seq)
      .map((h) => {
        const flat = h.text.replace(/\s+/g, ' ');
        return `${h.role === 'user' ? 'User' : 'Agent'}: ${flat.length > 400 ? `${flat.slice(0, 399).trimEnd()}…` : flat}`;
      })
      .join('\n');
  }

  /** The note for the exchanges the agent has not seen, taken the moment its next turn is accepted; '' when there are none. */
  consume(chatId: string): string {
    const owed = this.owed.get(chatId);
    if (!owed || owed.length === 0) {
      this.inNote.delete(chatId);
      return '';
    }
    this.owed.delete(chatId);
    this.inNote.set(chatId, new Set(owed.map((m) => m.seq)));
    // A reply still waiting to be spoken has said nothing yet.
    const lines = owed
      .filter((m) => m.text.trim() !== '')
      .map(
        (m) => `${m.role === 'user' ? 'User' : m.role === 'call' ? 'Call' : 'Voice'}: ${m.text}`,
      );
    if (lines.length === 0) return '';
    return voiceConversationNote(lines);
  }

  private requireChat(chatId: string): void {
    if (!this.host.chatState.has(chatId)) throw new ChatNotFoundError(chatId);
  }

  private emit(chatId: string, build: (seq: number) => WireEvent): number {
    this.requireChat(chatId);
    const seq = this.host.events.nextSeq(chatId);
    this.host.events.emit(build(seq));
    return seq;
  }

  private message(
    req: { chatId: string; role: Role; content: string; unspoken?: string },
    seq: number,
    createdAt: number,
  ): WireEvent {
    return {
      type: 'chat.message',
      chatId: req.chatId,
      role: req.role,
      content: req.content,
      ...(req.unspoken ? { unspoken: req.unspoken } : {}),
      seq,
      createdAt,
    };
  }

  private track(chatId: string) {
    const state = this.host.chatState.get(chatId);
    const meta = this.host.metaStore.read(chatId);
    if (!state || !meta) throw new ChatNotFoundError(chatId);
    const branchId = meta.activeBranchId ?? this.host.events.branchIdFor(chatId);
    return {
      state,
      meta,
      read: (fromSeq = -1) => readTrack(this.host.chatLog, chatId, meta, branchId, fromSeq),
    };
  }
}

/** The note that gives an agent the voice exchanges it has not seen, one line each. */
export function voiceConversationNote(lines: readonly string[]): string {
  return noteFor('note.voice-conversation', { conversation: lines.join('\n') });
}
