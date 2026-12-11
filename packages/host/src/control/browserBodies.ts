import { z } from 'zod';

// `chatId` is baked from PATCH_CHAT_ID and carried to the tab; a browser tab is not scoped to
// one chat's folder, so it is not checked against an existing chat.
export const BrowserOpenBody = z
  .object({
    chatId: z.string().min(1),
    url: z.string().min(1),
    profile: z.enum(['logged-in', 'logged-out']).optional(),
  })
  .strict();

export const BrowserHandoffBody = z
  .object({
    chatId: z.string().min(1),
    branchId: z.string().min(1).optional(),
    tabId: z.string().min(1),
    reason: z.string().min(1),
    callbackPort: z.number().int().min(1).max(65535).optional(),
    timeoutSeconds: z.number().int().min(10).max(3600).optional(),
    share: z.boolean().optional(),
  })
  .strict();

export const BrowserTabIdBody = z.object({ tabId: z.string().min(1) }).strict();

export const BrowserMouseBody = z
  .object({
    chatId: z.string().min(1),
    tabId: z.string().min(1),
    action: z.enum(['click', 'double_click', 'right_click', 'move', 'drag', 'scroll']),
    x: z.number().optional(),
    y: z.number().optional(),
    toX: z.number().optional(),
    toY: z.number().optional(),
    scrollX: z.number().optional(),
    scrollY: z.number().optional(),
  })
  .strict();

export const BrowserKeyBody = z
  .object({
    chatId: z.string().min(1),
    tabId: z.string().min(1),
    keys: z.array(z.string().min(1)).min(1),
  })
  .strict();

export const BrowserClickBody = z
  .object({ tabId: z.string().min(1), ref: z.string().min(1) })
  .strict();

export const BrowserTypeBody = z
  .object({
    tabId: z.string().min(1),
    ref: z.string().min(1),
    text: z.string(),
    submit: z.boolean().optional(),
  })
  .strict();

export const BrowserFillFormBody = z
  .object({
    tabId: z.string().min(1),
    fields: z.array(z.object({ ref: z.string().min(1), value: z.string() })).min(1),
  })
  .strict();

export const BrowserSelectBody = z
  .object({ tabId: z.string().min(1), ref: z.string().min(1), value: z.string() })
  .strict();

export const BrowserUploadBody = z
  .object({
    tabId: z.string().min(1),
    ref: z.string().min(1).optional(),
    filePaths: z.array(z.string().min(1)).min(1),
  })
  .strict();

export const BrowserReadBody = z
  .object({
    tabId: z.string().min(1),
    mode: z.enum(['snapshot', 'text', 'structured', 'accessibility']).optional(),
    ref: z.string().min(1).optional(),
    maxChars: z.number().int().min(100).max(500_000).optional(),
  })
  .strict();

export const BrowserScreenshotBody = z
  .object({
    tabId: z.string().min(1),
    ref: z.string().min(1).optional(),
    fullPage: z.boolean().optional(),
  })
  .strict();

export const BrowserNavigateBody = z
  .object({
    tabId: z.string().min(1),
    action: z.enum(['goto', 'back', 'forward', 'reload']),
    url: z.string().min(1).optional(),
  })
  .strict();

export const BrowserWaitBody = z
  .object({
    tabId: z.string().min(1),
    text: z.string().min(1).optional(),
    textGone: z.string().min(1).optional(),
    selector: z.string().min(1).optional(),
    state: z.enum(['visible', 'hidden', 'attached', 'detached']).optional(),
    ref: z.string().min(1).optional(),
    url: z.string().min(1).optional(),
    networkIdle: z.boolean().optional(),
    ms: z.number().int().min(0).max(30_000).optional(),
    timeoutMs: z.number().int().min(100).max(120_000).optional(),
  })
  .strict();

const BrowserTarget = {
  tabId: z.string().min(1),
  ref: z.string().min(1).optional(),
  selector: z.string().min(1).optional(),
};
export const BrowserInteractBody = z.discriminatedUnion('action', [
  z.object({ ...BrowserTarget, action: z.literal('hover') }).strict(),
  z.object({ ...BrowserTarget, action: z.literal('scroll_to') }).strict(),
  z
    .object({
      ...BrowserTarget,
      action: z.literal('drag'),
      toRef: z.string().min(1).optional(),
      toSelector: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      ...BrowserTarget,
      action: z.literal('press'),
      keys: z.array(z.string().min(1)).min(1),
    })
    .strict(),
  z
    .object({
      ...BrowserTarget,
      action: z.literal('select_text'),
      text: z.string().min(1).optional(),
    })
    .strict(),
  z.object({ tabId: z.string().min(1), action: z.literal('copy') }).strict(),
  z.object({ tabId: z.string().min(1), action: z.literal('paste') }).strict(),
  z.object({ tabId: z.string().min(1), action: z.literal('clipboard_read') }).strict(),
  z
    .object({ tabId: z.string().min(1), action: z.literal('clipboard_write'), text: z.string() })
    .strict(),
]);

export const BrowserDialogBody = z
  .object({
    tabId: z.string().min(1),
    accept: z.boolean().optional(),
    promptText: z.string().optional(),
  })
  .strict();

export const BrowserDownloadsBody = z
  .object({
    tabId: z.string().min(1).optional(),
    waitSeconds: z.number().int().min(0).max(120).optional(),
  })
  .strict();

const BrowserCookie = z.record(z.unknown());
const BrowserOrigins = z.array(
  z
    .object({
      origin: z.string().min(1),
      localStorage: z.array(z.object({ name: z.string(), value: z.string() }).strict()),
    })
    .strict(),
);
export const BrowserStateBody = z.discriminatedUnion('action', [
  z
    .object({
      tabId: z.string().min(1),
      action: z.literal('get'),
      domain: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      tabId: z.string().min(1),
      action: z.literal('set'),
      cookies: z.array(BrowserCookie).optional(),
      origins: BrowserOrigins.optional(),
      localStorage: z.record(z.string()).optional(),
    })
    .strict(),
  z
    .object({
      tabId: z.string().min(1),
      action: z.literal('save'),
      path: z.string().min(1),
      domain: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({ tabId: z.string().min(1), action: z.literal('load'), path: z.string().min(1) })
    .strict(),
  z
    .object({
      tabId: z.string().min(1),
      action: z.literal('clear'),
      cookies: z.boolean().optional(),
      localStorage: z.boolean().optional(),
    })
    .strict(),
]);

export const BrowserEvalBody = z
  .object({
    tabId: z.string().min(1),
    expression: z.string().min(1),
    frameUrl: z.string().min(1).optional(),
  })
  .strict();

export const BrowserConsoleBody = z
  .object({
    tabId: z.string().min(1),
    level: z.string().min(1).optional(),
    limit: z.number().int().min(1).max(500).optional(),
    clear: z.boolean().optional(),
  })
  .strict();

export const BrowserNetworkBody = z
  .object({
    tabId: z.string().min(1),
    urlContains: z.string().min(1).optional(),
    limit: z.number().int().min(1).max(500).optional(),
    clear: z.boolean().optional(),
    bodyOf: z.number().int().min(1).optional(),
  })
  .strict();

export const BrowserViewportBody = z
  .object({
    tabId: z.string().min(1),
    width: z.number().int().optional(),
    height: z.number().int().optional(),
    device: z.string().min(1).optional(),
    reset: z.boolean().optional(),
  })
  .strict();
