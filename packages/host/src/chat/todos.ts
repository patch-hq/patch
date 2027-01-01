import { randomUUID } from 'node:crypto';
import { isReservedSpecialThread, type TodoItem } from '@patch/wire';
import type { ChatState } from '../chatState.js';
import {
  TODO_PREFIX,
  buildTodoFireNote,
  carryTodoAttachments,
  keepCompletedHistory,
  markTodoStarted,
  parseTodoWriteArgs,
  selectNextTodo,
} from '../todos.js';
import type { ChatPart } from './context.js';

export type ChatTodosHost = ChatPart<'intake' | 'permissionMode', 'autoAdvanceTodos'>;

/** The chat's task list (patch/todo.md): the agent's TodoWrite mirrored, a surface's edit adopted, and the next item fired at each idle settle. */
export class ChatTodos {
  constructor(private readonly host: ChatTodosHost) {}

  /**
   * A surface rewrites the list wholesale. The agent's own TodoWrite state cannot be written from
   * outside its session, so the edit is flagged and its next turn carries a note to adopt the list.
   */
  set(chatId: string, todos: TodoItem[], byPerson?: boolean): void {
    const state = this.host.chatState.require(chatId);
    if (!byPerson) this.markRestricted(chatId, state);
    state.todosEditedBy = byPerson ? 'person' : 'agent';
    // The user's list supersedes whatever was last fired, even when the head item's text matches it.
    state.lastFiredTodo = null;
    this.commit(chatId, state, todos);
  }

  /** Mirror a native TodoWrite call. Args that are not the TodoWrite shape leave the list untouched. */
  mirrorWrite(chatId: string, toolName: string, args: unknown): void {
    if (this.host.opts.autoAdvanceTodos !== true || toolName !== 'TodoWrite') return;
    if (isReservedSpecialThread(chatId)) return;
    const state = this.host.chatState.get(chatId);
    if (!state) return;
    const todos = parseTodoWriteArgs(args);
    if (todos === null) {
      this.host.logger.warn({ chatId }, 'TodoWrite args unrecognised; leaving todo list unchanged');
      return;
    }
    this.markRestricted(chatId, state);
    this.commit(
      chatId,
      state,
      keepCompletedHistory(carryTodoAttachments(todos, state.todos), state.todos),
    );
  }

  /**
   * At an idle settle, fire the next pending item back into the chat as a `[todo]` turn so the agent
   * works its list one focused turn at a time. An item a whole turn left incomplete is marked in
   * progress rather than fired again, which would nag the agent in a loop.
   */
  advance(chatId: string): void {
    if (this.host.opts.autoAdvanceTodos !== true || isReservedSpecialThread(chatId)) return;
    const state = this.host.chatState.get(chatId);
    if (!state) return;
    const decision = selectNextTodo(state.todos, state.lastFiredTodo);
    if (decision.action === 'clear') {
      state.lastFiredTodo = null;
      // Nothing is left that the restricted turn listed.
      if (state.todosRestricted) {
        delete state.todosRestricted;
        this.host.metaStore.update(chatId, (m) => ({ ...m, todosRestricted: undefined }));
      }
      return;
    }
    if (decision.action === 'stalled') {
      const started = markTodoStarted(state.todos, decision);
      if (started === null) return;
      this.commit(chatId, state, started);
      this.host.logger.info(
        { chatId, todo: decision.text },
        'todo turn settled without completing its item; marked in progress, not re-fired',
      );
      return;
    }
    state.lastFiredTodo = { text: decision.text, occurrence: decision.occurrence };
    // Origin is machine: one request from the user became many turns, and notifying per item would notify per item.
    this.host.intake
      .sendInput({
        chatId,
        // The reminder tells the agent the item is its own TodoWrite item to close out; it is stripped from the persisted turn.
        message: buildTodoFireNote(decision.text) + `${TODO_PREFIX}${decision.text}`,
        localId: randomUUID(),
        ...(decision.attachments ? { attachments: decision.attachments } : {}),
        origin: 'machine',
        started: { type: 'trigger', source: 'todo', detail: decision.text },
        restricted: state.todosRestricted === true,
      })
      .catch((err: unknown) =>
        this.host.logger.warn({ chatId, err }, 'todo auto-advance failed to fire next item'),
      );
  }

  /** What an agent lists in a restricted chat fires restricted. */
  private markRestricted(chatId: string, state: ChatState): void {
    if (state.todosRestricted || !this.host.permissionMode.restrictedNow(chatId)) return;
    state.todosRestricted = true;
    this.host.metaStore.update(chatId, (m) => ({ ...m, todosRestricted: true as const }));
  }

  private commit(chatId: string, state: ChatState, todos: TodoItem[]): void {
    state.todos = todos;
    this.host.metaStore.update(chatId, (m) => ({ ...m, todos }));
    state.lastUpdated = this.host.now();
    state.lastActivityAt = state.lastUpdated;
    this.host.emitState(chatId);
  }
}
