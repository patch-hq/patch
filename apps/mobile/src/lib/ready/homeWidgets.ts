// The home-screen widgets that show chats (spec/15 § Home-screen widgets): one
// list, handed to the native side as JSON to store. The Chats, One chat and
// Unread widgets each draw from it.

import { NativeEventEmitter } from 'react-native';
import { deriveBadge, type WaitingAsk } from '@patch/wire';
import { needsAttention, type ChatRow } from '@patch/client';
import { homeLine } from '../badge';
import { loadCredential } from '../credential';
import { deriveChatTitle } from '../labels';
import { requireNative } from '../nativeModule';
import { homeState, READY_LABEL, readyState, type HomeState } from './rowState';
import type { Drawing } from './readySurfaces';

export interface PatchHomeWidgets {
  setChats(json: string): Promise<void>;
  actionSettled(actionId: string, result: 'sent' | 'failed' | 'refused'): Promise<void>;
  takeVoiceChat(): Promise<boolean>;
  addListener(event: string): void;
  removeListeners(count: number): void;
}

export const homeWidgetsModule = (): PatchHomeWidgets => requireNative('PatchHomeWidgets');

/** What the user can do about a chat from the home screen. */
type Answer =
  | { by: 'reply' }
  | { by: 'question'; requestId: string; questionText: string; notice: string }
  | { by: 'approval'; requestId: string; notice: string }
  /** Its request has to be read whole, in the chat. */
  | { by: 'opening' };

const ORDER: readonly HomeState[] = ['waiting', 'failed', 'ready', 'running', 'read'];

function answerTo(row: ChatRow, ask: WaitingAsk | undefined): Answer {
  const { kind, requestId, questionText } = ask?.actions ?? {};
  if (ask && requestId && kind === 'permission') {
    return { by: 'approval', requestId, notice: ask.notice };
  }
  if (ask && requestId && questionText && kind === 'question') {
    return { by: 'question', requestId, questionText, notice: ask.notice };
  }
  return { by: row.chatStatus?.waitingOn === 'permission' ? 'opening' : 'reply' };
}

/** More than the One chat widget can show. */
const LINE_CHARS = 280;

function lineOf(row: ChatRow): string {
  const line = homeLine(row, deriveBadge(row));
  if (line === '' && needsAttention(row)) return READY_LABEL[readyState(row)];
  if (line.length <= LINE_CHARS) return line;
  return `${Array.from(line.slice(0, LINE_CHARS)).slice(0, -1).join('')}…`;
}

export interface HomeChats {
  rows: readonly ChatRow[];
  asks: ReadonlyMap<string, WaitingAsk>;
  /** False when the server did not answer, so what is held may be old. */
  answered: boolean;
}

/** Why the widgets cannot show the chats as they are now, if they cannot. */
function problem(answered: boolean): 'unpaired' | 'unreachable' | null {
  if (loadCredential() === null) return 'unpaired';
  return answered ? null : 'unreachable';
}

export function homeWidgets({ rows, asks, answered }: HomeChats): Drawing {
  const chats = rows
    .map((row) => {
      const ask = asks.get(row.chatId);
      return {
        chatId: row.chatId,
        title: deriveChatTitle(row),
        line: ask?.line ?? lineOf(row),
        state: homeState(row),
        at: row.lastUserActivity,
        answer: answerTo(row, ask),
      };
    })
    .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || b.at - a.at);
  const json = JSON.stringify({ problem: problem(answered), chats });
  return {
    key: json,
    failed: 'homeWidgetsFailed',
    draw: () => homeWidgetsModule().setChats(json),
  };
}

/** Call `open` for each tap on the New chat widget's mic: one that launched the app, and any that comes later. */
export function onVoiceChatTap(open: () => void): () => void {
  const module = homeWidgetsModule();
  const take = (): void =>
    void module.takeVoiceChat().then((tapped) => {
      if (tapped) open();
    });
  const sub = new NativeEventEmitter(module).addListener('PatchHomeVoiceChat', take);
  take();
  return () => sub.remove();
}
