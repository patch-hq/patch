import { z } from 'zod';
import type { Detail } from '../sensitive/card.js';
import type { Group } from './group.js';

/** How the server names what a request points at, so a card says a chat's title, a computer's name and an account's label rather than ids. */
export interface Names {
  chat(chatId: string): string | undefined;
  computer(hostId: string): string | undefined;
  account(accountId: string): string | undefined;
}

export const text = (label: string, value: string | undefined): Detail[] =>
  value === undefined || value === '' ? [] : [{ label, value, kind: 'text' }];
export const path = (label: string, value: string | undefined): Detail[] =>
  value === undefined || value === '' ? [] : [{ label, value, kind: 'path' }];
export const quote = (label: string, value: string | undefined): Detail[] =>
  value === undefined || value === '' ? [] : [{ label, value, kind: 'quote' }];

const MAX_NAME_CHARS = 120;
const short = (name: string): string =>
  name.length > MAX_NAME_CHARS ? `${name.slice(0, MAX_NAME_CHARS)}…` : name;
export const chatName = (names: Names, chatId: string): string =>
  short(names.chat(chatId) ?? chatId);
export const computerName = (names: Names, hostId: string): string =>
  short(names.computer(hostId) ?? hostId);
export const accountName = (names: Names, accountId: string): string =>
  short(names.account(accountId) ?? accountId);

export const str = z.string().min(1);
export const optStr = z.string().optional();
export const strict = <T extends z.ZodRawShape>(shape: T) => z.object(shape).strict();

/** How far a request can be allowed beyond once: not at all, for the chat, or for the chat and every agent. */
export type Reach = 'none' | 'chat' | 'all';

/** The two answers of a request that is not an ordinary Allow and Deny. */
export interface Buttons {
  yes: string;
  no: string;
}

export interface RequestDef {
  group: Group;
  /** The words a person is shown. A request reaching no entry is an error, never a generic title. */
  title: string;
  /** What Allow lets a chat or all agents do, after "Let this chat …": exactly what is granted for this subject. */
  allows(subject: never): string;
  buttons?: Buttons;
  subject: z.ZodTypeAny;
  details(subject: never, names: Names): Detail[];
  /** The chats the request reaches. One in the asking chat's lineage never asks. */
  chats(subject: never): string[];
  /** The levels this one can be allowed at. */
  reach(subject: never): Reach;
  /** Asks whatever the group is set to. */
  every(subject: never): boolean;
  /** One approval is good for every such request until the turn ends, for this subject alone. */
  lasts(subject: never): boolean;
  /** An agent's own tool call, which a terminal's chat view may allow once. Everything else is a person's app's to answer. */
  byTerminal: boolean;
}

interface Spec<S extends z.ZodTypeAny> {
  group: Group;
  title: string;
  allows: string | ((subject: z.infer<S>) => string);
  buttons?: Buttons;
  subject: S;
  /** None for a request of the `files` group: what the agent's own tool was given is drawn from its arguments. */
  details?: (subject: z.infer<S>, names: Names) => Detail[];
  chats?: (subject: z.infer<S>) => string[];
  reach?: Reach | ((subject: z.infer<S>) => Reach);
  every?: (subject: z.infer<S>) => boolean;
  lasts?: true | ((subject: z.infer<S>) => boolean);
  byTerminal?: true;
}

const fn = <T, R>(value: R | ((subject: T) => R) | undefined, fallback: R): ((s: T) => R) =>
  typeof value === 'function' ? (value as (s: T) => R) : () => value ?? fallback;

export function request<S extends z.ZodTypeAny>(spec: Spec<S>): RequestDef {
  const { group, title, subject, buttons } = spec;
  return {
    group,
    title,
    allows: fn<never, string>(spec.allows, '') as RequestDef['allows'],
    subject,
    details: (spec.details ?? (() => [])) as RequestDef['details'],
    chats: (spec.chats ?? (() => [])) as RequestDef['chats'],
    reach: fn<never, Reach>(spec.reach, 'none') as RequestDef['reach'],
    every: (spec.every ?? (() => false)) as RequestDef['every'],
    lasts: (spec.lasts === true
      ? () => true
      : (spec.lasts ?? (() => false))) as RequestDef['lasts'],
    byTerminal: spec.byTerminal === true,
    ...(buttons ? { buttons } : {}),
  };
}

/** What each kind of entry says Allow lets an agent do, and how far it reaches. */
export const WHO = {
  patch: { allows: 'control Patch', reach: 'all' },
  devices: { allows: 'use your phone, speakers and TV', reach: 'all' },
  accounts: { allows: 'change accounts, keys and devices', reach: 'none' },
} as const satisfies Record<string, { allows: string; reach: Reach }>;
