// What each tab kind looks like and where it lives: title, icon, URL, content.
// Which fields a kind has, and whether it is a singleton, is in model/types.ts (KINDS).
import { lazy, type ComponentType, type JSX } from 'react';
import {
  Archive,
  Copy,
  FileText,
  FolderTree,
  History,
  ListOrdered,
  ShieldCheck,
  Webhook,
  Globe,
  InboxIcon,
  Layers,
  ListChecks,
  LayoutTemplate,
  MessageSquare,
  Settings,
  SquarePen,
  TerminalSquare,
  type LucideIcon,
} from 'lucide-react';
import { SPECIAL_THREAD_IDS, stripMarkdown } from '@patch/wire';
import { deriveChatTitle } from '../lib/chatTitle.js';
import { type Connection, useChatStore } from '@patch/client';
import { SETTINGS_PAGES, SETTINGS_PAGE_ALIASES } from '@patch/wire/settings';
import type { Kind, Ref, RefOf, Tab } from '../model/types.js';

export interface TitleCtx {
  /** The name of the thing a ref points at (chat, job, pad, artifact), when known. */
  name(ref: Ref): string | undefined;
}

export interface ContentProps<R extends Ref> {
  ref: R;
  tab: Tab;
  focused: boolean;
  ws: Connection | null;
  clearSeq(): void;
}

export interface KindBehaviour<R extends Ref> {
  title(ref: R, ctx: TitleCtx): string;
  icon: LucideIcon;
  path(ref: R): string;
  parse(url: URL): R | null;
  Content: ComponentType<ContentProps<R>>;
}

const enc = encodeURIComponent;

const segments = (url: URL): string[] =>
  url.pathname.split('/').filter(Boolean).map(decodeURIComponent);

function query(params: Record<string, string | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, v);
  return q.size > 0 ? `?${q}` : '';
}

function pick<K extends string>(url: URL, keys: K[]): Partial<Record<K, string>> {
  return Object.fromEntries(
    keys.flatMap((k) => {
      const v = url.searchParams.get(k);
      return v === null ? [] : [[k, v]];
    }),
  ) as Partial<Record<K, string>>;
}

function chatTitle(chatId: string, ctx: TitleCtx): string {
  if (chatId === SPECIAL_THREAD_IDS.manager) return 'Manager';
  return stripMarkdown(deriveChatTitle(ctx.name({ kind: 'chat', chatId }) ?? null));
}

const content = <R extends Ref, C>(
  load: () => Promise<C>,
  render: (loaded: C, props: ContentProps<R>) => JSX.Element,
) =>
  lazy(async () => {
    const loaded = await load();
    return { default: (props: ContentProps<R>) => render(loaded, props) };
  });

const chatSub = (sub: string) => (url: URL) => {
  const [head, chatId, tail] = segments(url);
  return head === 'chats' && chatId && tail === sub && segments(url).length === 3 ? chatId : null;
};

const simple = <K extends Kind>(kind: K, path: string) => ({
  path: () => path,
  parse: (url: URL) => (url.pathname === path ? ({ kind } as RefOf<K>) : null),
});

export const TAB_KINDS: { [K in Kind]: KindBehaviour<RefOf<K>> } = {
  chat: {
    title: (r, ctx) => chatTitle(r.chatId, ctx),
    icon: MessageSquare,
    path: (r) => `/chats/${enc(r.chatId)}`,
    parse: (url) => {
      const [head, chatId, ...rest] = segments(url);
      return head === 'chats' && chatId && chatId !== 'new' && rest.length === 0
        ? { kind: 'chat', chatId }
        : null;
    },
    Content: content(
      () =>
        Promise.all([
          import('../routes/ChatRoute.js').then((m) => m.ChatRoute),
          import('../components/SideThreadsPanel.js').then((m) => m.SideThreadsPanel),
        ]),
      ([Chat, SideThreads], { ref, tab, focused, ws, clearSeq }) => (
        <div className="chat-tab-host">
          <Chat
            ws={ws}
            chatId={ref.chatId}
            focused={focused}
            initialSeq={tab.pendingSeq ?? null}
            onSeqConsumed={clearSeq}
          />
          <SideThreads hostChatId={ref.chatId} />
        </div>
      ),
    ),
  },
  newChat: {
    title: () => 'New chat',
    icon: SquarePen,
    path: (r) =>
      `/chats/new${query({ draft: r.draft, folder: r.folder, host: r.host, model: r.model })}`,
    parse: (url) => {
      const [head, id, ...rest] = segments(url);
      return head === 'chats' && id === 'new' && rest.length === 0
        ? { kind: 'newChat', ...pick(url, ['draft', 'folder', 'host', 'model']) }
        : null;
    },
    Content: content(
      () => import('../routes/NewChatRoute.js').then((m) => m.NewChatRoute),
      (NewChat, { ref, tab, ws }) => <NewChat tabRef={ref} tabId={tab.id} ws={ws} />,
    ),
  },
  terminal: {
    title: (r, ctx) => `Terminal · ${chatTitle(r.chatId, ctx)}`,
    icon: TerminalSquare,
    path: (r) => `/chats/${enc(r.chatId)}/terminal`,
    parse: (url) => {
      const chatId = chatSub('terminal')(url);
      return chatId ? { kind: 'terminal', chatId } : null;
    },
    Content: content(
      () => import('../components/TerminalPanel.js').then((m) => m.TerminalPanel),
      (Terminal, { ref, ws, focused }) => (
        <Terminal
          chatId={ref.chatId}
          folder={useChatStore.getState().chats[ref.chatId]?.folder ?? ''}
          ws={ws}
          focused={focused}
        />
      ),
    ),
  },
  browser: {
    title: (r, ctx) => `Browser · ${chatTitle(r.chatId, ctx)}`,
    icon: Globe,
    path: (r) => `/chats/${enc(r.chatId)}/browser`,
    parse: (url) => {
      const chatId = chatSub('browser')(url);
      return chatId ? { kind: 'browser', chatId } : null;
    },
    Content: content(
      () => import('../components/BrowserView.js').then((m) => m.BrowserView),
      (Browser, { ref }) => <Browser chatId={ref.chatId} />,
    ),
  },
  jobs: {
    title: () => 'Jobs',
    icon: FolderTree,
    ...simple('jobs', '/jobs'),
    Content: content(
      () => import('../routes/jobs/list/JobsPage.js').then((m) => m.JobsPage),
      (Jobs) => <Jobs />,
    ),
  },
  job: {
    title: (r, ctx) => (r.jobId === 'new' ? 'New job' : (ctx.name(r) ?? 'Job')),
    icon: FolderTree,
    path: (r) => `/jobs/${enc(r.jobId)}`,
    parse: (url) => {
      const [head, jobId, ...rest] = segments(url);
      return head === 'jobs' && jobId && rest.length === 0 ? { kind: 'job', jobId } : null;
    },
    Content: content(
      () => import('../routes/jobs/editor/JobEditorTab.js').then((m) => m.JobEditorTab),
      (Editor, { ref, tab, focused }) => (
        <Editor jobId={ref.jobId} tabId={tab.id} focused={focused} />
      ),
    ),
  },
  jobRuns: {
    title: (r, ctx) => `${ctx.name(r) ?? 'Job'} · Runs`,
    icon: History,
    path: (r) => `/jobs/${enc(r.jobId)}/runs${query({ run: r.run })}`,
    parse: (url) => {
      const [head, jobId, sub, ...rest] = segments(url);
      return head === 'jobs' && jobId && sub === 'runs' && rest.length === 0
        ? { kind: 'jobRuns', jobId, ...pick(url, ['run']) }
        : null;
    },
    Content: content(
      () => import('../routes/jobs/runs/RunsTab.js').then((m) => m.RunsTab),
      (Runs, { ref }) => <Runs jobId={ref.jobId} run={ref.run} />,
    ),
  },
  jobPrompt: {
    title: (r, ctx) => `${ctx.name(r) ?? 'Job'} · Prompt`,
    icon: FileText,
    path: (r) => `/jobs/${enc(r.jobId)}/prompt`,
    parse: (url) => {
      const [head, jobId, sub, ...rest] = segments(url);
      return head === 'jobs' && jobId && sub === 'prompt' && rest.length === 0
        ? { kind: 'jobPrompt', jobId }
        : null;
    },
    Content: content(
      () => import('../routes/jobs/prompt/PromptTab.js').then((m) => m.PromptTab),
      (Prompt, { ref }) => <Prompt jobId={ref.jobId} />,
    ),
  },
  jobSequence: {
    title: (r, ctx) => `${ctx.name(r) ?? 'Job'} · Sequence`,
    icon: ListOrdered,
    path: (r) => `/jobs/sequence/${enc(r.head)}`,
    parse: (url) => {
      const [head, sub, headId, ...rest] = segments(url);
      return head === 'jobs' && sub === 'sequence' && headId && rest.length === 0
        ? { kind: 'jobSequence', head: headId }
        : null;
    },
    Content: content(
      () => import('../routes/jobs/sequence/SequenceTab.js').then((m) => m.SequenceTab),
      (Sequence, { ref, tab }) => <Sequence head={ref.head} tabId={tab.id} />,
    ),
  },
  webhook: {
    title: (r, ctx) => (r.addressId === 'new' ? 'New webhook' : (ctx.name(r) ?? 'Webhook')),
    icon: Webhook,
    path: (r) => `/jobs/webhooks/${enc(r.addressId)}`,
    parse: (url) => {
      const [head, sub, addressId, ...rest] = segments(url);
      return head === 'jobs' &&
        sub === 'webhooks' &&
        addressId &&
        addressId !== 'access' &&
        addressId !== 'group' &&
        rest.length === 0
        ? { kind: 'webhook', addressId }
        : null;
    },
    Content: content(
      () => import('../routes/webhooks/WebhookTab.js').then((m) => m.WebhookTab),
      (Tab, { ref, tab }) => <Tab addressId={ref.addressId} tabId={tab.id} />,
    ),
  },
  webhookGroup: {
    title: (r, ctx) => ctx.name(r) ?? 'Webhook group',
    icon: Webhook,
    path: (r) => `/jobs/webhooks/group/${enc(r.groupId)}`,
    parse: (url) => {
      const [head, sub, group, groupId, ...rest] = segments(url);
      return head === 'jobs' &&
        sub === 'webhooks' &&
        group === 'group' &&
        groupId &&
        rest.length === 0
        ? { kind: 'webhookGroup', groupId }
        : null;
    },
    Content: content(
      () => import('../routes/webhooks/GroupTab.js').then((m) => m.GroupTab),
      (Tab, { ref }) => <Tab groupId={ref.groupId} />,
    ),
  },
  webhookAccess: {
    title: () => 'Chat access',
    icon: ShieldCheck,
    path: () => '/jobs/webhooks/access',
    parse: (url) => {
      const [head, sub, access, ...rest] = segments(url);
      return head === 'jobs' && sub === 'webhooks' && access === 'access' && rest.length === 0
        ? { kind: 'webhookAccess' }
        : null;
    },
    Content: content(
      () => import('../routes/webhooks/AccessTab.js').then((m) => m.AccessTab),
      (Tab) => <Tab />,
    ),
  },
  settings: {
    title: () => 'Settings',
    icon: Settings,
    path: (r) =>
      `/settings${r.page ? `/${enc(r.page)}` : ''}${query({ host: r.host, prompt: r.prompt })}`,
    parse: (url) => {
      const [head, sub, ...rest] = segments(url);
      if (head !== 'settings' || rest.length > 0) return null;
      const page = sub === undefined ? undefined : (SETTINGS_PAGE_ALIASES[sub] ?? sub);
      return SETTINGS_PAGES.some((p) => p.id === page) && page
        ? { kind: 'settings', page, ...pick(url, ['host', 'prompt']) }
        : { kind: 'settings' };
    },
    Content: content(
      () => import('../routes/SettingsRoute.js').then((m) => m.SettingsRoute),
      (Settings, { ref, tab }) => (
        <Settings page={ref.page} host={ref.host} prompt={ref.prompt} tabId={tab.id} />
      ),
    ),
  },
  pads: {
    title: () => 'Pads',
    icon: Layers,
    ...simple('pads', '/pads'),
    Content: content(
      () => import('../components/PadsPage.js').then((m) => m.PadsPage),
      (Pads) => <Pads />,
    ),
  },
  pad: {
    title: (r, ctx) => ctx.name(r) ?? 'Pad',
    icon: Layers,
    path: (r) => `/pads/${enc(r.padId)}`,
    parse: (url) => {
      const [head, padId, ...rest] = segments(url);
      return head === 'pads' && padId && padId !== 'new' && rest.length === 0
        ? { kind: 'pad', padId }
        : null;
    },
    Content: content(
      () => import('../components/PadPane.js').then((m) => m.PadPane),
      (Pad, { ref }) => <Pad padId={ref.padId} />,
    ),
  },
  newPad: {
    title: () => 'New Pad',
    icon: Layers,
    path: (r) => `/pads/new${query({ chatId: r.chatId })}`,
    parse: (url) => {
      const [head, id, ...rest] = segments(url);
      return head === 'pads' && id === 'new' && rest.length === 0
        ? { kind: 'newPad', ...pick(url, ['chatId']) }
        : null;
    },
    Content: content(
      () => import('../components/NewPadPage.js').then((m) => m.NewPadPage),
      (NewPad, { ref, tab }) => <NewPad chatId={ref.chatId} tabId={tab.id} />,
    ),
  },
  artifacts: {
    title: () => 'Artifacts',
    icon: LayoutTemplate,
    path: (r) => `/artifacts${r.tab === 'templates' ? '/templates' : ''}`,
    parse: (url) =>
      url.pathname === '/artifacts'
        ? { kind: 'artifacts' }
        : url.pathname === '/artifacts/templates'
          ? { kind: 'artifacts', tab: 'templates' }
          : null,
    Content: content(
      () => import('../components/ArtifactsPage.js').then((m) => m.ArtifactsPage),
      (Artifacts, { ref, tab }) => <Artifacts show={ref.tab} tabId={tab.id} />,
    ),
  },
  template: {
    title: (r, ctx) => ctx.name(r) ?? 'Template',
    icon: Copy,
    path: (r) => `/artifacts/templates/${enc(r.templateId)}`,
    parse: (url) => {
      const [head, sub, templateId, ...rest] = segments(url);
      return head === 'artifacts' && sub === 'templates' && templateId && rest.length === 0
        ? { kind: 'template', templateId }
        : null;
    },
    Content: content(
      () => import('../components/TemplatePage.js').then((m) => m.TemplatePage),
      (Template, { ref }) => <Template templateId={ref.templateId} />,
    ),
  },
  inbox: {
    title: () => 'Inbox',
    icon: InboxIcon,
    path: () => '/inbox',
    // With the pages it replaced: an address saved before then still opens it.
    parse: (url) =>
      ['/inbox', '/triage', '/waiting'].includes(url.pathname) ? { kind: 'inbox' } : null,
    Content: content(
      () => import('../components/InboxPage.js').then((m) => m.InboxPage),
      (Inbox, { ws }) => <Inbox ws={ws} />,
    ),
  },
  artifact: {
    title: (r, ctx) => ctx.name(r) ?? 'Artifact',
    icon: LayoutTemplate,
    path: (r) => `/chats/${enc(r.chatId)}/artifacts/${enc(r.artifactId)}`,
    parse: (url) => {
      const [head, chatId, sub, artifactId, ...rest] = segments(url);
      return head === 'chats' && chatId && sub === 'artifacts' && artifactId && rest.length === 0
        ? { kind: 'artifact', chatId, artifactId }
        : null;
    },
    Content: content(
      () => import('../components/ArtifactPane.js').then((m) => m.ArtifactPane),
      (Artifact, { ref }) => <Artifact chatId={ref.chatId} artifactId={ref.artifactId} />,
    ),
  },
  view: {
    title: (r, ctx) => ctx.name(r) ?? 'View',
    icon: ListChecks,
    path: (r) => `/chats/${enc(r.chatId)}/views/${enc(r.viewId)}`,
    parse: (url) => {
      const [head, chatId, sub, viewId, ...rest] = segments(url);
      return head === 'chats' && chatId && sub === 'views' && viewId && rest.length === 0
        ? { kind: 'view', chatId, viewId }
        : null;
    },
    Content: content(
      () => import('../components/ViewPane.js').then((m) => m.ViewPane),
      (View, { ref }) => <View viewId={ref.viewId} />,
    ),
  },
  lifecycle: {
    title: (r) => r.section.charAt(0).toUpperCase() + r.section.slice(1),
    icon: Archive,
    path: (r) => `/lifecycle/${enc(r.section)}${query({ folder: r.folder, host: r.host })}`,
    parse: (url) => {
      const [head, section, ...rest] = segments(url);
      return head === 'lifecycle' && section && rest.length === 0
        ? { kind: 'lifecycle', section, ...pick(url, ['folder', 'host']) }
        : null;
    },
    Content: content(
      () => import('../routes/LifecycleRoute.js').then((m) => m.LifecycleRoute),
      (Lifecycle, { ref }) => (
        <Lifecycle section={ref.section} folder={ref.folder} host={ref.host} />
      ),
    ),
  },
  web: {
    title: (r) => new URL(r.url).host,
    icon: Globe,
    path: (r) => `/web${query({ url: r.url })}`,
    parse: (url) => {
      const target = url.searchParams.get('url');
      return url.pathname === '/web' && target !== null ? { kind: 'web', url: target } : null;
    },
    Content: content(
      () => import('../components/WebPane.js').then((m) => m.WebPane),
      (Web, { ref, tab }) => <Web tabId={tab.id} url={ref.url} />,
    ),
  },
  file: {
    title: (r) => r.path.slice(r.path.lastIndexOf('/') + 1),
    icon: FileText,
    path: (r) =>
      `/files/${enc(r.hostId)}${r.path.split('/').map(enc).join('/')}${query({ line: r.line })}`,
    parse: (url) => {
      const [head, hostId, ...rest] = segments(url);
      return head === 'files' && hostId && rest.length > 0
        ? { kind: 'file', hostId, path: `/${rest.join('/')}`, ...pick(url, ['line']) }
        : null;
    },
    Content: content(
      () => import('../files/FileTab.js').then((m) => m.FileTab),
      (Tab, { ref, focused }) => (
        <Tab hostId={ref.hostId} path={ref.path} line={ref.line} focused={focused} />
      ),
    ),
  },
};

export function pathOf(ref: Ref): string {
  return (TAB_KINDS[ref.kind] as KindBehaviour<Ref>).path(ref);
}

/** The ref a URL (path plus query) opens, or null when it names nothing. */
export function parseUrl(path: string): Ref | null {
  const url = new URL(path, 'http://patch.local');
  for (const kind of Object.keys(TAB_KINDS) as Kind[]) {
    const ref = (TAB_KINDS[kind] as KindBehaviour<Ref>).parse(url);
    if (ref) return ref;
  }
  return null;
}
