// The requests each Patch tool stands for: its own control route, and any other way the socket offers to do
// the same thing, on this host or through the relay to the server. Hiding a switched-off tool takes it from
// the model; this is what takes it from the `patch` CLI and anything else in the chat's shell
// (spec/02 § Tools switched off).

import type { FastifyRequest } from 'fastify';
import { patchToolId } from '@patch/wire';
import * as c from '@patch/wire/control';
import { serverPath } from './caller.js';
import { parse, refuse } from './errors.js';
import { chatGet, chatStopHere, serverApiRelay } from './hostRoutes.js';

/** A route's body, or its query when it has none. */
type Said = Readonly<Record<string, unknown>>;
/** A route of this socket, or one of the server's as its own table names it. */
type Route = Pick<c.RouteDef, 'method' | 'path'> | `${c.RouteDef['method']} /api/${string}`;
type When = (said: Said) => boolean;
type Door = Route | { route: Route; when: When };

const op = (route: Route, ...ops: string[]): Door => ({
  route,
  when: (said) => ops.includes(said['op'] as string),
});
const action = (route: Route, name: string): Door => ({
  route,
  when: (said) => said['action'] === name,
});
const timer = (name: string): Door[] => [action(c.timers, name), action('POST /api/timers', name)];
const screen = (name: string): Door => action(c.screens, name);
const view = (...ops: string[]): Door[] => [
  op(c.view, ...ops),
  op('POST /api/views/agent', ...ops),
];
const call = (name: string): Door => op('POST /api/calls/command', name);

/** Where tools share a route, `when` tells their requests apart; a request several tools make is listed by each. */
export const TOOL_DOORS: Readonly<Record<string, readonly Door[]>> = {
  patch_peek: [c.peek, chatGet, 'GET /api/chats/:id'],
  patch_history: [c.history, 'GET /api/chats/:id/history', 'GET /api/chats/:chatId/context'],
  patch_list_chats: [
    { route: c.listChats, when: (said) => said['scope'] !== 'open' },
    'GET /api/chats',
  ],
  patch_list_open_chats: [
    { route: c.listChats, when: (said) => said['scope'] === 'open' },
    'POST /api/chats/query',
  ],
  patch_search_chats: [c.searchChats, 'GET /api/chats/search'],
  patch_activity: [c.activity, 'GET /api/activity'],
  patch_host_log: [c.hostLog, 'GET /api/hosts/:hostId/log'],
  patch_send_to: [c.sendTo, 'POST /api/chats/:id/send-to', 'POST /api/threads/:thread/send-to'],
  patch_send_back: [c.sendBack],
  patch_stop: [c.stop, c.chatStop, chatStopHere, 'POST /api/chats/:id/stop'],
  patch_snooze: [c.snooze, c.chatSnooze, 'POST /api/chats/:id/snooze'],
  patch_spawn: [c.spawn, 'POST /api/chats', 'POST /api/new-chat-drafts/:draftId/promote'],
  patch_list_accounts: [c.accounts, c.accountsList],
  patch_hosts: [c.hostsList, 'GET /api/hosts'],
  patch_manager: [c.managerStatus, c.managerSet],

  patch_agent: [c.delegateStart],
  patch_agent_list: [c.delegateList],
  patch_agent_send: [c.delegateSend],
  patch_agent_stop: [c.delegateStop, 'POST /api/chats/:id/delegates/:delegateId/:action'],
  patch_watch: [c.watch],
  patch_watch_list: [c.watchList],
  patch_watch_output: [c.watchOutput, 'GET /api/chats/:id/watch/:taskId/output'],
  patch_watch_stop: [c.watchStop],
  patch_goal_set: [c.goalSet, 'POST /api/chats/:id/goal'],
  patch_goal_get: [c.goalGet],
  judge_status: [c.judgeStatus],

  patch_wake_me: [
    { route: c.wake, when: (said) => said['every'] === undefined },
    'POST /api/chats/:id/reminder',
  ],
  patch_loop: [
    { route: c.wake, when: (said) => said['every'] !== undefined },
    'POST /api/chats/:id/loop',
  ],
  patch_wake_status: [c.wakeStatus],
  patch_cancel_wake: [c.wakeCancel],
  patch_set_timer: timer('set'),
  patch_update_timer: timer('update'),
  patch_cancel_timer: timer('cancel'),
  patch_list_timers: timer('list'),

  patch_list_screens: [screen('list')],
  patch_show_on_screen: [screen('show')],
  patch_update_screen: [screen('update')],
  patch_remove_from_screen: [screen('remove')],
  patch_show_card: [screen('show_card')],
  patch_list_cards: [screen('list_cards')],
  patch_dismiss_card: [screen('dismiss_card'), 'DELETE /api/cards/:id'],
  patch_tv_status: [screen('tv_status'), 'GET /api/tv'],
  patch_tv_open: [screen('tv_open')],
  patch_tv_control: [screen('tv_control')],
  patch_tv_show: [screen('tv_show')],
  patch_tv_limits: [screen('tv_limits'), 'GET /api/tv', 'PUT /api/tv/bedtime'],

  patch_notify: [{ route: c.notify, when: (said) => said['channel'] !== 'speakers' }],
  patch_speak: [
    { route: c.notify, when: (said) => said['channel'] === 'speakers' },
    'POST /api/speak-test',
  ],
  patch_phone: [c.phone],
  patch_report: [c.report, 'POST /api/reports/agent'],
  patch_post: [c.appPost, 'POST /api/app-items/post'],
  patch_call: [c.placeCall, call('start')],
  patch_end_call: [c.endCall, call('end')],
  patch_switch_call: [c.switchCall, call('move')],
  patch_play_audio: [c.playCallAudio],
  patch_decide: [c.decide],
  patch_ask_human: [
    {
      route: c.decide,
      when: ({ cards }) => Array.isArray(cards) && cards.every((card) => card?.kind === 'todo'),
    },
    c.decisions,
  ],
  patch_decisions: [c.decisions],
  patch_offer_feature: [c.offerFeature],
  patch_experimental_list: [c.experimentalList],

  patch_artifact: [c.artifact, 'PUT /api/chats/:id/artifacts/:artifactId/data'],
  patch_artifact_list: [c.artifactList, 'GET /api/chats/:id/artifacts'],
  patch_artifact_archive: [c.artifactArchive, 'POST /api/chats/:id/artifacts/archive'],
  patch_template_list: [op(c.artifactTemplate, 'list'), 'GET /api/artifact-templates'],
  patch_template_use: [
    op(c.artifactTemplate, 'use'),
    'GET /api/artifact-templates/:id',
    'POST /api/artifact-templates/:id/used',
  ],
  patch_template_save: [op(c.artifactTemplate, 'save'), 'POST /api/artifact-templates'],
  view_file: [c.viewFile],
  link_file: [c.linkFile],
  patch_pad_create: [op(c.pad, 'create'), 'POST /api/pads'],
  patch_pad_update: [op(c.pad, 'update')],
  patch_pad_reply: [op(c.pad, 'reply')],
  patch_pad_list: [op(c.pad, 'list'), 'GET /api/pads'],
  patch_pad_collect: [op(c.pad, 'collect'), 'POST /api/pads/:id/send'],
  patch_capture_screen: [op(c.pad, 'capture')],
  patch_meeting_notes: [c.meetingNotes],
  patch_view_set: view('set'),
  patch_view_patch: view('patch'),
  patch_view_read: view('read', 'list'),

  patch_watch_webhook: [c.webhookWatch],
  patch_watch_webhook_list: [c.webhookWatchList],
  patch_watch_webhook_cancel: [c.webhookWatchCancel],
  patch_webhooks: [c.webhookList, 'GET /api/addresses'],
  patch_webhook_get: [c.webhookGet, 'GET /api/addresses/:id'],
  patch_webhook_create: [c.webhookCreate, 'POST /api/addresses'],
  patch_webhook_update: [c.webhookUpdate, 'PATCH /api/addresses/:id'],
  patch_webhook_rotate_secret: [c.webhookRotate, 'POST /api/addresses/:id/rotate-secret'],
  patch_webhook_end_previous_secret: [
    c.webhookEndPrevious,
    'POST /api/addresses/:id/end-previous-secret',
  ],
  patch_webhook_delete: [c.webhookDelete, 'DELETE /api/addresses/:id'],
  patch_webhook_groups: [c.webhookGroups, 'GET /api/webhook-groups'],
  patch_webhook_group_create: [c.webhookGroupCreate, 'POST /api/webhook-groups'],
  patch_webhook_group_rename: [c.webhookGroupRename, 'PATCH /api/webhook-groups/:id'],
  patch_webhook_group_delete: [c.webhookGroupDelete, 'DELETE /api/webhook-groups/:id'],
  patch_webhook_group_add: [
    c.webhookGroupAdd,
    'POST /api/webhook-groups/:id/addresses',
    'PUT /api/addresses/:id/groups',
  ],
  patch_webhook_group_remove: [
    c.webhookGroupRemove,
    'POST /api/webhook-groups/:id/addresses/remove',
    'PUT /api/addresses/:id/groups',
  ],
  patch_webhook_requests: [
    c.webhookRequests,
    'GET /api/addresses/:id/requests',
    'GET /api/webhook-groups/:id/requests',
  ],
  patch_webhook_request: [c.webhookRequest, 'GET /api/webhook-requests/:requestId'],
  patch_subscribe: [c.webhookSubscribe],
  patch_subscription_update: [c.webhookSubscriptionUpdate],
  patch_subscriptions: [c.webhookSubscriptions, 'GET /api/webhook-subscriptions'],
  patch_unsubscribe: [c.webhookUnsubscribe, 'DELETE /api/webhook-subscriptions/:jobId'],

  patch_browser_open: [c.browserOpen],
  patch_browser_read: [c.browserRead],
  patch_browser_click: [c.browserClick],
  patch_browser_type: [c.browserType],
  patch_browser_fill_form: [c.browserFillForm],
  patch_browser_select: [c.browserSelect],
  patch_browser_upload: [c.browserUpload],
  patch_browser_screenshot: [c.browserScreenshot],
  patch_browser_mouse: [c.browserMouse],
  patch_browser_key: [c.browserKey],
  patch_browser_handoff: [c.browserHandoff],
  patch_browser_navigate: [c.browserNavigate],
  patch_browser_switch_tab: [c.browserSwitchTab],
  patch_browser_wait: [c.browserWait],
  patch_browser_interact: [c.browserInteract],
  patch_browser_dialog: [c.browserDialog],
  patch_browser_downloads: [c.browserDownloads],
  patch_browser_state: [c.browserState],
  patch_browser_eval: [c.browserEval],
  patch_browser_console: [c.browserConsole],
  patch_browser_network: [c.browserNetwork],
  patch_browser_viewport: [c.browserViewport],
  patch_browser_tabs: [c.browserTabs],
  patch_browser_close: [c.browserClose],
  patch_screen_status: [c.screenStatus],
  patch_screen_open: [c.screenOpen],
  patch_screen_look: [c.screenLook],
  patch_screen_act: [c.screenAct],
  patch_screen_screenshot: [c.screenScreenshot],
  patch_screen_mouse: [c.screenMouse],
  patch_screen_keys: [c.screenKeys],
  patch_screen_type: [c.screenType],
};

const keyOf = (route: Route): string =>
  typeof route === 'string' ? route : `${route.method} ${route.path}`;

/** Each route's tools, by its method and path pattern. */
const BY_ROUTE = new Map<string, Array<{ tool: string; when: When }>>();
for (const [tool, doors] of Object.entries(TOOL_DOORS)) {
  for (const door of doors) {
    const { route, when } =
      typeof door === 'object' && 'when' in door ? door : { route: door, when: () => true };
    const key = keyOf(route);
    BY_ROUTE.set(key, [...(BY_ROUTE.get(key) ?? []), { tool, when }]);
  }
}
const SERVER_PATTERNS = [...BY_ROUTE.keys()]
  .filter((key) => key.includes(' /api/'))
  .map((key) => ({ key, pattern: new RegExp(`^${key.replace(/:\w+/g, '[^/]+')}$`) }));

/** The route a call reaches, which through the relay is one of the server's, and what it says there. */
function reached(req: FastifyRequest): { key: string; said: unknown } {
  const key = `${req.method} ${req.routeOptions.url}`;
  if (key !== keyOf(serverApiRelay)) {
    return { key, said: req.method === 'GET' ? req.query : req.body };
  }
  const { method, path, body } = parse(serverApiRelay.body, req.body);
  const sent = `${method} ${decodeURI(serverPath(path).pathname)}`;
  // A path spelled out in the table is itself, before it is some `:id`.
  const route = BY_ROUTE.has(sent)
    ? sent
    : SERVER_PATTERNS.find(({ pattern }) => pattern.test(sent))?.key;
  return { key: route ?? sent, said: body };
}

/** The tools that make this request. */
function toolsMaking(req: FastifyRequest): string[] {
  const { key, said } = reached(req);
  const fields = (typeof said === 'object' && said !== null ? said : {}) as Said;
  return (BY_ROUTE.get(key) ?? []).flatMap((t) => (t.when(fields) ? [t.tool] : []));
}

/** What starts work, reaches another chat or reaches the person: so many a minute, whichever door it comes by. */
const LIMITED = new Set([
  'patch_send_to',
  'patch_stop',
  'patch_snooze',
  'patch_spawn',
  'patch_agent',
  'patch_watch',
  'patch_wake_me',
  'patch_loop',
  'patch_notify',
  'patch_speak',
  'patch_report',
  'patch_post',
  'patch_call',
  'patch_play_audio',
  'patch_decide',
  'patch_offer_feature',
]);

/** The tool whose rate limit a request counts against, if any. */
export const limitedTool = (req: FastifyRequest): string | undefined =>
  toolsMaking(req).find((tool) => LIMITED.has(tool));

/** Throws for a request that only tools in `off` make. */
export function refuseSwitchedOff(req: FastifyRequest, off: readonly string[]): void {
  const tools = toolsMaking(req);
  if (tools.length === 0 || tools.some((tool) => !off.includes(patchToolId(tool)))) return;
  throw refuse(
    403,
    'forbidden',
    `Switched off for this chat: ${tools.join(', ')}. That holds for every way of asking Patch for it, and no approval changes it.`,
  );
}
