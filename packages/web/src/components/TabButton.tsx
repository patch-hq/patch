// One tab in a row: kind icon (a chat draws its status), title, a dot while it has
// unsaved changes, and a close ×. It is light on purpose: a row can hold hundreds.
import { useJobs } from '../lib/jobs.js';
import { useChatRow } from '../lib/chatRows.js';
import { usePad } from '../lib/pads.js';
import { memo, useLayoutEffect, useRef, useState, type JSX, type MouseEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { LucideIcon } from 'lucide-react';
import { api } from '../api/rest.js';
import { TAB_KINDS, type KindBehaviour } from '../layout/tabKinds.js';
import { chatIdOf } from '../model/select.js';
import type { Ref, Tab } from '../model/types.js';
import { chatWhere } from '../lib/chatWhere.js';
import { templatesCopy, useChatStore, useHostName } from '@patch/client';
import { artifactQuery } from '../lib/artifactQuery.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useActionGlyphs, shortcutTitle } from '../lib/shortcuts.js';
import { isSpecialThread } from './chatActions.js';
import { ChatStatusBadge } from './ChatStatusBadge.js';
import { Mic } from 'lucide-react';
import { CloseIcon } from './icons.js';
import { toggleChatDictation } from '../lib/composerMic.js';
import { useDictationSessionStore } from '../stores/dictationSessionStore.js';
import { dragSource } from './useTabDrag.js';

const behaviour = (ref: Ref): KindBehaviour<Ref> => TAB_KINDS[ref.kind] as KindBehaviour<Ref>;

function Label({ text, hover = text }: { text: string; hover?: string }): JSX.Element {
  return (
    <span className="pane-tab-title" title={hover}>
      {text}
    </span>
  );
}

/** Titles that come from a chat row or the chat's timeline, read from the store. */
function StoreTitle({ tabRef }: { tabRef: Ref }): JSX.Element {
  const text = useChatStore((s) =>
    behaviour(tabRef).title(tabRef, {
      name: (r) => {
        if (r.kind === 'view') {
          const entry = s.timelines[r.chatId]?.find(
            (e) => e.kind === 'artifact' && e.artifactId === `view-${r.viewId}`,
          );
          return entry?.artifactTitle;
        }
        const id = chatIdOf(r);
        return (id && s.chats[id]?.name) || undefined;
      },
    }),
  );
  return <Label text={text} />;
}

/** A chat's tab says in its tooltip where the chat runs. */
function ChatTitle({ tabRef }: { tabRef: Ref & { kind: 'chat' } }): JSX.Element {
  const row = useChatRow(tabRef.chatId);
  const host = useHostName(row?.hostId ?? '');
  const label = behaviour(tabRef).title(tabRef, { name: () => row?.name || undefined });
  const where = row ? chatWhere(row.folder, (host ?? '').trim(), isSpecialThread(row.chatId)) : '';
  return <Label text={label} hover={where === '' ? label : `${label}\n${where}`} />;
}

type JobRef = Ref & { kind: 'job' | 'jobRuns' | 'jobPrompt' | 'jobSequence' };

/** The job a job-kind tab is about; a sequence is named for its first job. */
const jobIdOf = (r: JobRef): string => (r.kind === 'jobSequence' ? r.head : r.jobId);

function JobTitle({ tabRef }: { tabRef: JobRef }): JSX.Element {
  const { data } = useJobs();
  const name = data?.jobs.find((j) => j.id === jobIdOf(tabRef))?.name;
  return <Label text={behaviour(tabRef).title(tabRef, { name: () => name })} />;
}

function WebhookTitle({
  tabRef,
}: {
  tabRef: Ref & { kind: 'webhook' | 'webhookGroup' };
}): JSX.Element {
  const address = useQuery({ queryKey: ['addresses'], queryFn: () => api.listAddresses() });
  const groups = useQuery({ queryKey: ['webhook-groups'], queryFn: () => api.listWebhookGroups() });
  const name =
    tabRef.kind === 'webhook'
      ? address.data?.addresses.find((a) => a.id === tabRef.addressId)?.name
      : groups.data?.groups.find((g) => g.id === tabRef.groupId)?.name;
  return <Label text={behaviour(tabRef).title(tabRef, { name: () => name })} />;
}

function PadTitle({ tabRef }: { tabRef: Ref & { kind: 'pad' } }): JSX.Element {
  const { pad } = usePad(tabRef.padId);
  return <Label text={behaviour(tabRef).title(tabRef, { name: () => pad?.name })} />;
}

/** From the chat's timeline, which names it as it is republished, or the server when that is not loaded. */
function ArtifactTitle({ tabRef }: { tabRef: Ref & { kind: 'artifact' } }): JSX.Element {
  const { chatId, artifactId } = tabRef;
  const live = useChatStore(
    (s) =>
      s.timelines[chatId]?.find((e) => e.kind === 'artifact' && e.artifactId === artifactId)
        ?.artifactTitle,
  );
  const { data } = useQuery(artifactQuery(chatId, artifactId));
  return <Label text={behaviour(tabRef).title(tabRef, { name: () => live ?? data?.title })} />;
}

function TemplateTitle({ tabRef }: { tabRef: Ref & { kind: 'template' } }): JSX.Element {
  const name = templatesCopy().use(
    (c) => c.value?.templates.find((t) => t.templateId === tabRef.templateId)?.name,
  );
  return <Label text={behaviour(tabRef).title(tabRef, { name: () => name })} />;
}

function Title({ tab }: { tab: Tab }): JSX.Element {
  const tabRef = tab.ref;
  if (tabRef.kind === 'web')
    return (
      <Label text={tab.page?.title || behaviour(tabRef).title(tabRef, { name: () => undefined })} />
    );
  if (tabRef.kind === 'chat') return <ChatTitle tabRef={tabRef} />;
  if (
    tabRef.kind === 'job' ||
    tabRef.kind === 'jobRuns' ||
    tabRef.kind === 'jobPrompt' ||
    tabRef.kind === 'jobSequence'
  ) {
    return <JobTitle tabRef={tabRef} />;
  }
  if (tabRef.kind === 'webhook' || tabRef.kind === 'webhookGroup') {
    return <WebhookTitle tabRef={tabRef} />;
  }
  if (tabRef.kind === 'pad') return <PadTitle tabRef={tabRef} />;
  if (tabRef.kind === 'artifact') return <ArtifactTitle tabRef={tabRef} />;
  if (tabRef.kind === 'template') return <TemplateTitle tabRef={tabRef} />;
  return <StoreTitle tabRef={tabRef} />;
}

function ChatBadge({ chatId }: { chatId: string }): JSX.Element | null {
  const row = useChatRow(chatId);
  return row ? <ChatStatusBadge row={row} /> : null;
}

/** Dictate into this chat's composer; stays on the tab while it is listening. */
function TabMic({ chatId, onActivate }: { chatId: string; onActivate(): void }): JSX.Element {
  const dictating = useDictationSessionStore(
    (s) => s.session?.target.kind === 'composer' && s.session.target.id === chatId,
  );
  return (
    <button
      type="button"
      tabIndex={-1}
      className={`icon-btn pane-tab-mic${dictating ? ' active' : ''}`}
      data-testid={`tab-mic-${chatId}`}
      aria-label={dictating ? 'Stop dictating' : 'Dictate into this chat'}
      aria-pressed={dictating}
      title={dictating ? 'Stop dictating' : 'Dictate'}
      onClick={(e) => {
        e.stopPropagation();
        onActivate();
        toggleChatDictation(chatId, e.timeStamp);
      }}
    >
      <Mic size={14} aria-hidden />
    </button>
  );
}

export const TabButton = memo(function TabButton({
  tab,
  groupId,
  active,
  shown,
  subject,
  closesGroup,
  onContextMenu,
}: {
  tab: Tab;
  groupId: string;
  /** On screen: the active tab, or beside it in its split. */
  shown: boolean;
  /** The workspace's own tab, which leads the row. */
  subject: boolean;
  closesGroup: boolean;
  active: boolean;
  onContextMenu(e: MouseEvent, tab: Tab): void;
}): JSX.Element {
  const onActivate = (): void => useLayoutStore.getState().setActive(groupId, tab.id);
  const onClose = (): void => void useLayoutStore.getState().closeTab(tab.id);
  const closeGlyphs = useActionGlyphs('closeTab');
  const el = useRef<HTMLDivElement>(null);
  const ref = tab.ref;
  const Icon = behaviour(ref).icon;
  useLayoutEffect(() => {
    if (active) el.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active]);
  return (
    <div
      ref={el}
      role="tab"
      tabIndex={0}
      aria-selected={active}
      className={`pane-tab${shown ? ' shown' : ''}${active ? ' active' : ''}`}
      data-testid={`tab-${tab.id}`}
      onClick={onActivate}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
        e.preventDefault();
        onActivate();
      }}
      onAuxClick={(e) => {
        if (e.button !== 1) return;
        e.preventDefault();
        onClose();
      }}
      onContextMenu={(e) => onContextMenu(e, tab)}
      {...(subject ? {} : dragSource(tab))}
    >
      {ref.kind === 'chat' ? (
        <ChatBadge chatId={ref.chatId} />
      ) : tab.page?.favicon ? (
        <Favicon src={tab.page.favicon} Icon={Icon} />
      ) : (
        <Icon size={16} aria-hidden />
      )}
      <Title tab={tab} />
      {tab.dirty ? (
        <span
          className="pane-tab-dirty-dot"
          data-testid={`tab-dirty-${tab.id}`}
          aria-label="unsaved changes"
        />
      ) : null}
      {ref.kind === 'chat' ? <TabMic chatId={ref.chatId} onActivate={onActivate} /> : null}
      <button
        type="button"
        tabIndex={-1}
        className="icon-btn pane-tab-close"
        data-testid={`tab-close-${tab.id}`}
        aria-label={closesGroup ? 'Close group' : 'Close tab'}
        title={shortcutTitle(closesGroup ? 'Close group' : 'Close tab', closeGlyphs)}
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
      >
        <CloseIcon size={12} />
      </button>
    </div>
  );
});

/** A page names its icon before anyone knows it loads; one that does not is the kind's icon. */
function Favicon({ src, Icon }: { src: string; Icon: LucideIcon }): JSX.Element {
  const [failed, setFailed] = useState<string | null>(null);
  if (failed === src) return <Icon size={16} aria-hidden />;
  return (
    <img
      className="pane-tab-favicon"
      src={src}
      width={16}
      height={16}
      alt=""
      onError={() => setFailed(src)}
    />
  );
}
