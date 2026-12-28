import { z } from 'zod';
import { route } from './route.js';

// The calling chat is carried to the tab it opens; a browser tab is not scoped to one chat's
// folder, so it is not checked against an existing chat.
const BrowserOpenBody = z
  .object({
    url: z.string().min(1),
    profile: z.enum(['logged-in', 'logged-out']).optional(),
  })
  .strict();

const BrowserHandoffBody = z
  .object({
    branchId: z.string().min(1).optional(),
    tabId: z.string().min(1),
    reason: z.string().min(1),
    callbackPort: z.number().int().min(1).max(65535).optional(),
    timeoutSeconds: z.number().int().min(10).max(3600).optional(),
    share: z.boolean().optional(),
  })
  .strict();

const BrowserTabIdBody = z.object({ tabId: z.string().min(1) }).strict();

const BrowserMouseBody = z
  .object({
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

const BrowserKeyBody = z
  .object({
    tabId: z.string().min(1),
    keys: z.array(z.string().min(1)).min(1),
  })
  .strict();

const BrowserClickBody = z.object({ tabId: z.string().min(1), ref: z.string().min(1) }).strict();

const BrowserTypeBody = z
  .object({
    tabId: z.string().min(1),
    ref: z.string().min(1),
    text: z.string(),
    submit: z.boolean().optional(),
  })
  .strict();

const BrowserFillFormBody = z
  .object({
    tabId: z.string().min(1),
    fields: z.array(z.object({ ref: z.string().min(1), value: z.string() })).min(1),
  })
  .strict();

const BrowserSelectBody = z
  .object({ tabId: z.string().min(1), ref: z.string().min(1), value: z.string() })
  .strict();

const BrowserUploadBody = z
  .object({
    tabId: z.string().min(1),
    ref: z.string().min(1).optional(),
    filePaths: z.array(z.string().min(1)).min(1),
  })
  .strict();

const BrowserReadBody = z
  .object({
    tabId: z.string().min(1),
    mode: z.enum(['snapshot', 'text', 'structured', 'accessibility']).optional(),
    ref: z.string().min(1).optional(),
    maxChars: z.number().int().min(100).max(500_000).optional(),
  })
  .strict();

const BrowserScreenshotBody = z
  .object({
    tabId: z.string().min(1),
    ref: z.string().min(1).optional(),
    fullPage: z.boolean().optional(),
  })
  .strict();

const BrowserNavigateBody = z
  .object({
    tabId: z.string().min(1),
    action: z.enum(['goto', 'back', 'forward', 'reload']),
    url: z.string().min(1).optional(),
  })
  .strict();

const BrowserWaitBody = z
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
const BrowserInteractBody = z.discriminatedUnion('action', [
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

const BrowserDialogBody = z
  .object({
    tabId: z.string().min(1),
    accept: z.boolean().optional(),
    promptText: z.string().optional(),
  })
  .strict();

const BrowserDownloadsBody = z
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
/** Whose part of the profile. Left out, a chat's own open sites. */
const StateSites = z.union([z.literal('all'), z.array(z.string().min(1)).min(1)]);
const BrowserStateBody = z.discriminatedUnion('action', [
  z
    .object({
      tabId: z.string().min(1),
      action: z.literal('get'),
      sites: StateSites.optional(),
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
      sites: StateSites.optional(),
    })
    .strict(),
  z
    .object({ tabId: z.string().min(1), action: z.literal('load'), path: z.string().min(1) })
    .strict(),
  z
    .object({
      tabId: z.string().min(1),
      action: z.literal('clear'),
      sites: StateSites.optional(),
      cookies: z.boolean().optional(),
      localStorage: z.boolean().optional(),
    })
    .strict(),
]);

const BrowserEvalBody = z
  .object({
    tabId: z.string().min(1),
    expression: z.string().min(1),
    frameUrl: z.string().min(1).optional(),
  })
  .strict();

const BrowserConsoleBody = z
  .object({
    tabId: z.string().min(1),
    level: z.string().min(1).optional(),
    limit: z.number().int().min(1).max(500).optional(),
    clear: z.boolean().optional(),
  })
  .strict();

const BrowserNetworkBody = z
  .object({
    tabId: z.string().min(1),
    urlContains: z.string().min(1).optional(),
    limit: z.number().int().min(1).max(500).optional(),
    clear: z.boolean().optional(),
    bodyOf: z.number().int().min(1).optional(),
  })
  .strict();

const BrowserViewportBody = z
  .object({
    tabId: z.string().min(1),
    width: z.number().int().optional(),
    height: z.number().int().optional(),
    device: z.string().min(1).optional(),
    reset: z.boolean().optional(),
  })
  .strict();

const ack = z.object({ ok: z.boolean() }).passthrough();
const shot = z.object({ data: z.string(), mimeType: z.string() });
const viewShot = ack.extend({ ...shot.shape, width: z.number(), height: z.number() });

/** Every browser route answers `{ ok: true, ...whatever the manager returned }`. */
const browserRoute = <const B extends z.ZodTypeAny, const R extends z.ZodTypeAny = typeof ack>(
  name: string,
  body: B,
  result: R = ack as unknown as R,
) => route({ method: 'POST', path: `/internal/browser/${name}`, body, result });

export const browserOpen = browserRoute('open', BrowserOpenBody);
export const browserRead = browserRoute('read', BrowserReadBody);
export const browserClick = browserRoute('click', BrowserClickBody);
export const browserHandoff = browserRoute('handoff', BrowserHandoffBody);
export const browserMouse = browserRoute('mouse', BrowserMouseBody, viewShot);
export const browserKey = browserRoute('key', BrowserKeyBody, viewShot);
export const browserType = browserRoute('type', BrowserTypeBody);
export const browserFillForm = browserRoute('fill_form', BrowserFillFormBody);
export const browserSelect = browserRoute('select', BrowserSelectBody);
export const browserUpload = browserRoute('upload', BrowserUploadBody);
export const browserScreenshot = browserRoute(
  'screenshot',
  BrowserScreenshotBody,
  ack.extend(shot.shape),
);
export const browserClose = browserRoute('close', BrowserTabIdBody);
export const browserNavigate = browserRoute('navigate', BrowserNavigateBody);
export const browserSwitchTab = browserRoute('switch_tab', BrowserTabIdBody);
export const browserWait = browserRoute('wait', BrowserWaitBody);
export const browserInteract = browserRoute('interact', BrowserInteractBody);
export const browserDialog = browserRoute('dialog', BrowserDialogBody);
export const browserDownloads = browserRoute('downloads', BrowserDownloadsBody);
export const browserState = browserRoute('state', BrowserStateBody);
export const browserEval = browserRoute('eval', BrowserEvalBody);
export const browserConsole = browserRoute('console', BrowserConsoleBody);
export const browserNetwork = browserRoute('network', BrowserNetworkBody);
export const browserViewport = browserRoute('viewport', BrowserViewportBody);

export const browserTabs = route({
  method: 'GET',
  path: '/internal/browser/tabs',
  result: ack.extend({ tabs: z.array(z.unknown()) }),
});
