import { z } from 'zod';
import { route } from './route.js';

// Screen control (spec/02 § Screen control, spec/06 § Screen tools): the computer the host runs
// on, used the way a person does. `chatId` is baked from PATCH_CHAT_ID; every call but status is
// gated by the host's Screen control mode for that chat.

const chatId = z.string().min(1);

const ScreenOpenBody = z
  .object({
    chatId,
    app: z.string().min(1).optional(),
    path: z.string().min(1).optional(),
    url: z.string().min(1).optional(),
  })
  .strict();

const ScreenLookBody = z
  .object({
    chatId,
    app: z.string().min(1).optional(),
    maxChars: z.number().int().min(500).max(500000).optional(),
  })
  .strict();

export const SCREEN_ACTIONS = ['press', 'focus', 'set_value', 'show_menu', 'raise'] as const;

const ScreenActBody = z
  .object({
    chatId,
    ref: z.string().min(1),
    action: z.enum(SCREEN_ACTIONS),
    value: z.string().optional(),
  })
  .strict();

const ScreenShotBody = z.object({ chatId }).strict();

export const SCREEN_POINTER_ACTIONS = [
  'click',
  'double_click',
  'right_click',
  'move',
  'drag',
  'scroll',
] as const;

const ScreenMouseBody = z
  .object({
    chatId,
    action: z.enum(SCREEN_POINTER_ACTIONS),
    x: z.number(),
    y: z.number(),
    toX: z.number().optional(),
    toY: z.number().optional(),
    scrollX: z.number().min(-10_000).max(10_000).optional(),
    scrollY: z.number().min(-10_000).max(10_000).optional(),
  })
  .strict();

const ScreenKeysBody = z.object({ chatId, keys: z.array(z.string().min(1)).min(1) }).strict();
const ScreenTypeBody = z.object({ chatId, text: z.string().min(1) }).strict();
const ScreenStatusBody = z.object({ chatId }).strict();

const ack = z.object({ ok: z.boolean() }).passthrough();
const shot = ack.extend({
  data: z.string(),
  mimeType: z.string(),
  width: z.number(),
  height: z.number(),
});

const screenRoute = <const B extends z.ZodTypeAny, const R extends z.ZodTypeAny = typeof ack>(
  name: string,
  body: B,
  result: R = ack as unknown as R,
) => route({ method: 'POST', path: `/internal/screen/${name}`, body, result });

export const screenStatus = screenRoute('status', ScreenStatusBody);
export const screenOpen = screenRoute('open', ScreenOpenBody);
export const screenLook = screenRoute('look', ScreenLookBody);
export const screenAct = screenRoute('act', ScreenActBody);
export const screenScreenshot = screenRoute('screenshot', ScreenShotBody, shot);
export const screenMouse = screenRoute('mouse', ScreenMouseBody, shot);
export const screenKeys = screenRoute('keys', ScreenKeysBody);
export const screenType = screenRoute('type', ScreenTypeBody);
