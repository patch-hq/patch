import { z } from 'zod';
import type { Area, Detail } from './card.js';

/** How the server names what a request points at, so a card says a chat's title, a computer's name and an account's label rather than ids. */
export interface Names {
  chat(chatId: string): string | undefined;
  computer(hostId: string): string | undefined;
  account(accountId: string): string | undefined;
}

export interface ActionDef {
  area: Area;
  /**
   * Whether this use asks every time: it offers no "always", and ignores the setting's Always allow and a chat's.
   * For what goes on running, or stays open, after the agent that asked has gone, and for what would act in
   * Patch itself. A request that mints asks every time by its route's scopes, whatever is said here.
   */
  everyTime(subject: never): boolean;
  /**
   * One approval is good for every such request until the turn ends, for an hour at most, from the chat its card
   * is on and that chat's subagents. What it is good for is its subject and nothing else of the request.
   */
  lasts: boolean;
  /** Fixed wording, chosen by Patch. Where it is made from the subject it is still wording picked by the route, never text from the request. */
  title: string | ((subject: never) => string);
  subject: z.ZodTypeAny;
  details(subject: never, names: Names): Detail[];
  /** The chats the action reaches. One in the asking chat's lineage never asks. */
  chats(subject: never): string[];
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

interface Spec<S extends z.ZodTypeAny> {
  area: Area;
  everyTime?: (subject: z.infer<S>) => boolean;
  lasts?: true;
  title: string | ((subject: z.infer<S>) => string);
  subject: S;
  details: (subject: z.infer<S>, names: Names) => Detail[];
  chats?: (subject: z.infer<S>) => string[];
}

export function action<S extends z.ZodTypeAny>(spec: Spec<S>): ActionDef {
  return {
    area: spec.area,
    everyTime: (spec.everyTime ?? (() => false)) as ActionDef['everyTime'],
    lasts: spec.lasts === true,
    title: spec.title as ActionDef['title'],
    subject: spec.subject,
    details: spec.details as ActionDef['details'],
    chats: (spec.chats ?? (() => [])) as ActionDef['chats'],
  };
}

export const str = z.string().min(1);
export const optStr = z.string().optional();
export const strict = <T extends z.ZodRawShape>(shape: T) => z.object(shape).strict();
