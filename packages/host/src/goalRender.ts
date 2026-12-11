import { tailCodePoints } from '@patch/wire';
import { cutAt } from './textClean.js';

type Message = { role: 'user' | 'assistant' | 'system'; content: string };

/** The agent's most recent message, bounded. */
export function renderAgentStatement(messages: ReadonlyArray<Message>, maxChars = 2000): string {
  const last = [...messages].reverse().find((m) => m.role === 'assistant')?.content;
  if (last === undefined || last === '') return '(the agent has not replied yet)';
  return last.length > maxChars ? `…\n${tailCodePoints(last, maxChars)}` : last;
}

/** Render a bounded `role: content` transcript. */
export function renderGoalTranscript(messages: ReadonlyArray<Message>, maxChars = 6000): string {
  const text = messages.map((m) => `${m.role}: ${m.content}`).join('\n\n');
  return text.length > maxChars ? `…\n${tailCodePoints(text, maxChars)}` : text;
}

export function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${cutAt(flat, max - 1).trimEnd()}…` : flat;
}

export function textOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((b) =>
        typeof b === 'object' && b !== null && (b as { type?: unknown }).type === 'text'
          ? String((b as { text?: unknown }).text ?? '')
          : '',
      )
      .filter((t) => t !== '')
      .join(' ');
  }
  return JSON.stringify(value) ?? '';
}
