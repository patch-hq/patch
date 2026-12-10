// `/chats/new`: the chat panel shape (header + composer) before the chat exists
// (spec/14 § Sidebar §8). The project and model pickers sit inside the chat
// window, under the empty state. The first message creates the chat in the
// chosen folder and this tab becomes that chat's tab, with no history entry.
import { useEffect, useState, type JSX } from 'react';
import { Edit3, FolderOpen, Home } from 'lucide-react';
import { errorCopy } from '@patch/wire';
import type { RefOf } from '../model/types.js';
import type { PatchWs } from '../api/ws.js';
import { EmptyChat } from '../components/EmptyChat.js';
import { ErrorDetail } from '../components/ErrorDetail.js';
import { RemoteCallBanner } from '../components/RemoteCallBanner.js';
import { Composer } from '../components/Composer.js';
import { TerminalPanel } from '../components/TerminalPanel.js';
import { getDesktopBridge } from '../lib/desktopBridge.js';
import { startMeeting } from '../lib/meetingControl.js';
import { openRef } from '../lib/open.js';
import { useWholeChatDrop } from '../lib/wholeChatDrop.js';
import { useDraftStore } from '../stores/draftStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useExperimental } from '../stores/preferencesStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { SetupRow } from './newchat/SetupRow.js';
import { useFolderChoice } from './newchat/useFolderChoice.js';
import { useModelChoice } from './newchat/useModelChoice.js';
import { useNewChatSend } from './newchat/useNewChatSend.js';

const HEAD_ICON = 18;

interface NewChatRouteProps {
  /** The tab's ref: its draft, and the folder, host and model the opener asked for. */
  tabRef: RefOf<'newChat'>;
  tabId: string;
  ws: PatchWs | null;
}

/**
 * Resolves WHICH draft this session is and mounts the panel on it. Resolved here,
 * above the panel, because the panel is keyed by the draft: pinning a freshly
 * minted id into the ref must not remount it and throw away what was done meanwhile.
 */
export function NewChatRoute({ tabRef, tabId, ws }: NewChatRouteProps): JSX.Element {
  const [draftId, setDraftId] = useState<string>(() => {
    const st = useDraftStore.getState();
    if (tabRef.draft && st.drafts[tabRef.draft]) return tabRef.draft;
    const id = st.create(tabRef.folder);
    if (tabRef.host) st.update(id, { hostId: tabRef.host });
    if (tabRef.model) st.update(id, { model: tabRef.model });
    return id;
  });
  // The ref naming a DIFFERENT existing draft is the sidebar switching drafts: adopt it.
  if (tabRef.draft && tabRef.draft !== draftId && useDraftStore.getState().drafts[tabRef.draft]) {
    setDraftId(tabRef.draft);
  }

  // Pin the resolved draft to the ref so a reload or Back lands on the SAME draft.
  useEffect(() => {
    if (tabRef.draft !== draftId) {
      useLayoutStore
        .getState()
        .navigate(tabId, { kind: 'newChat', draft: draftId }, { replace: true });
    }
  }, [tabRef.draft, draftId, tabId]);

  // A new chat nobody typed in is not one the user kept (spec/14 § New chat
  // drafts): collect them, sparing only the draft this screen sits on.
  useEffect(() => {
    useDraftStore.getState().pruneBlank(draftId);
  }, [draftId]);

  return (
    <NewChatPanel
      key={draftId}
      draftId={draftId}
      tabId={tabId}
      folderParam={tabRef.folder ?? null}
      ws={ws}
    />
  );
}

interface NewChatPanelProps {
  draftId: string;
  tabId: string;
  folderParam: string | null;
  ws: PatchWs | null;
}

function NewChatPanel({ draftId, tabId, folderParam, ws }: NewChatPanelProps): JSX.Element {
  const terminalAllowed = useExperimental('experimentalTerminal');
  const editorOn = useExperimental('experimentalEditor');
  const pushError = useUiStore((s) => s.pushError);
  const continuedFrom = useDraftStore((s) => s.drafts[draftId]?.continuedFrom);
  const draftFailure = useDraftStore((s) => s.drafts[draftId]?.failure);
  // The shell fills the panel in place of the setup screen and composer.
  const [terminalTakesPanel, setTerminalTakesPanel] = useState(false);
  const terminalOn = terminalAllowed && terminalTakesPanel;
  const [openPicker, setOpenPicker] = useState<'folder' | 'model' | null>(null);

  const choice = useFolderChoice({ draftId, folderParam });
  const { homeFolder } = choice;
  const modelChoice = useModelChoice({ draftId, pickerHostId: choice.pickerHostId });
  const send = useNewChatSend({
    draftId,
    tabId,
    ws,
    choice,
    modelChoice,
    continuedFrom,
    askForFolder: () => setOpenPicker('folder'),
  });

  function chooseFolder(path: string): void {
    choice.adoptFolder(path, choice.pickerHostId);
    setOpenPicker(null);
  }

  // A folder dropped on the screen (desktop app only: a browser never learns a
  // path) becomes the chat's folder, on this computer's host.
  function dropFolder(paths: string[]): void {
    const dropped = paths[0];
    const status = getDesktopBridge()?.localHost?.status();
    if (!dropped || !status) return;
    void status.then(
      (st) => {
        if (!st.installed || !st.hostId) {
          pushError(errorCopy.title('noLocalHost'), { detail: 'A dropped folder can’t be opened' });
          return;
        }
        choice.adoptFolder(dropped, st.hostId);
        setOpenPicker(null);
      },
      (err: unknown) => pushError(errorCopy.title('localHostFailed'), { detail: String(err) }),
    );
  }
  const chatDrop = useWholeChatDrop(
    {
      chatId: 'new',
      newChatDraftId: draftId,
      ...(modelChoice.effectiveModel ? { selectedModel: modelChoice.effectiveModel } : {}),
    },
    dropFolder,
  );

  return (
    <main
      className={`chat-main new-chat-main${chatDrop.dragActive ? ' chat-drag-active' : ''}`}
      data-testid="new-chat-main"
      onDragEnter={chatDrop.handlers.onDragEnter}
      onDragOver={chatDrop.handlers.onDragOver}
      onDragLeave={chatDrop.handlers.onDragLeave}
      onDrop={chatDrop.handlers.onDrop}
    >
      {chatDrop.dragActive ? (
        <div className="chat-drop-hint" data-testid="chat-drop-hint" aria-hidden>
          {chatDrop.dropBlocked ? 'Can’t attach right now' : 'Drop to attach'}
        </div>
      ) : null}
      <header className="chat-head" data-testid="chat-head">
        {/* The empty left zone carries the flex share that holds the title on centre. */}
        <div className="chat-head-left" />
        {/* Centre: the "New chat" title, on the same centred zone as a live
            chat's header. No folder/host crumb yet — the folder isn't chosen
            until the setup row below. */}
        <div className="chat-head-title">
          <div className="chat-head-title-row">
            <h1 className="chat-title display">New chat</h1>
          </div>
        </div>
        {/* Far right: Editor. A new chat has no session yet, so the button
            spawns the chat first, then opens the file browser (see
            createThenRun). Same control as a live chat's header, so the
            new-chat header reads identically; Call lives in the composer
            below, same as a live chat. */}
        <div className="chat-head-actions" data-testid="chat-head-actions">
          {editorOn ? (
            <button
              type="button"
              className="head-action"
              data-testid="new-chat-action-editor"
              aria-label="Editor"
              title="Editor"
              onClick={() =>
                void send.createThenRun((chatId) => openRef({ kind: 'files', chatId }, 'tool'))
              }
            >
              <Edit3 size={HEAD_ICON} aria-hidden />
            </button>
          ) : null}
        </div>
      </header>
      <RemoteCallBanner />
      {/* spec/14 § Terminal — the Chat / Terminal strip. This screen has no
          pane/tab system of its own (it is the pre-chat draft screen), so the
          switch is local state, not a `layoutStore` tab. */}
      {terminalAllowed ? (
        <div
          className="terminal-tabs"
          role="tablist"
          aria-label="Panel"
          data-testid="terminal-tabs"
        >
          <button
            type="button"
            role="tab"
            className={`terminal-tab ${terminalTakesPanel ? '' : 'active'}`}
            data-testid="terminal-tab-chat"
            aria-selected={!terminalTakesPanel}
            onClick={() => setTerminalTakesPanel(false)}
          >
            Chat
          </button>
          <button
            type="button"
            role="tab"
            className={`terminal-tab ${terminalTakesPanel ? 'active' : ''}`}
            data-testid="terminal-tab-terminal"
            aria-selected={terminalTakesPanel}
            onClick={() => setTerminalTakesPanel(true)}
          >
            Terminal
          </button>
        </div>
      ) : null}
      {terminalOn ? null : (
        <section className="chat-stream" data-testid="chat-stream">
          {/* Same measured column as the real transcript, so the pending message
            does not flash full width before the chat route takes over. */}
          <div className="chat-stream-content">
            {/* The empty state and the setup row centre TOGETHER as one block, so
              the pickers sit directly under the "New chat" title rather than
              drifting to the foot of the panel. */}
            <div className="new-chat-intro">
              {choice.folder.trim() === '' ? (
                <div className="folder-invite" data-testid="folder-invite">
                  <h2>Which folder should we work in?</h2>
                  <div className="folder-invite-row">
                    <button
                      type="button"
                      className="folder-invite-btn primary"
                      data-testid="folder-invite-choose"
                      onClick={() => setOpenPicker('folder')}
                    >
                      <FolderOpen size={16} aria-hidden /> Choose a folder
                    </button>
                    {homeFolder ? (
                      <button
                        type="button"
                        className="folder-invite-btn"
                        data-testid="folder-invite-home"
                        onClick={() => chooseFolder(homeFolder)}
                      >
                        <Home size={16} aria-hidden /> Home folder
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : (
                <EmptyChat title="" />
              )}
              {/* Not signed in is said by the banner and in the composer,
                  where sending fails — not a third time here. */}
              {draftFailure ? (
                <div className="new-chat-failed" data-testid="new-chat-failed" role="alert">
                  <p className="new-chat-failed-title">Chat didn’t start</p>
                  <p data-testid="new-chat-failed-error">{draftFailure.sentence}</p>
                  <ErrorDetail detail={draftFailure.detail ?? ''} testId="new-chat-failed-detail" />
                  <button
                    type="button"
                    data-testid="new-chat-resend"
                    disabled={send.submitting}
                    onClick={() => void send.resendFailed()}
                  >
                    Resend
                  </button>
                </div>
              ) : null}
              <SetupRow
                folder={choice}
                model={modelChoice}
                continuedFrom={continuedFrom}
                openPicker={openPicker}
                setOpenPicker={setOpenPicker}
                onChooseFolder={chooseFolder}
              />
            </div>
            {send.pendingFirst !== null ? (
              <div className="msg msg-user sending" data-testid="new-chat-pending-message">
                <div className="msg-content-row">
                  <div className="content md">{send.pendingFirst}</div>
                </div>
              </div>
            ) : null}
          </div>
        </section>
      )}
      {/* Signed out is said once, by the composer's own notice. */}
      {/* spec/14 § Terminal — available HERE above all: you are on this screen
          because the folder you want does not exist on the host yet, and a
          shell is how you clone it there. Rooted by the daemon (no folder
          claimed), so it opens even with nothing selected. */}
      {terminalOn ? <TerminalPanel chatId="new" ws={ws} /> : null}
      {terminalOn ? null : (
        <Composer
          key={draftId}
          chatId="new"
          selectedModel={modelChoice.effectiveModel ?? undefined}
          hostId={choice.pickerHostId}
          folder={choice.folder.trim()}
          resolveChatId={send.resolveNewChatId}
          onStartCall={() => void send.handleStartCall()}
          // (spec/14 & spec/15 § Composer → Attachments) — scopes
          // attach-time uploads under this draft's own id, since there's no
          // chatId yet to scope them under.
          newChatDraftId={draftId}
          onStartMeeting={() => void send.createThenRun((id) => void startMeeting(id))}
          autoFocus
          placeholder={choice.folder.trim() === '' ? 'Choose a folder to start' : undefined}
          onSend={send.handleSend}
        />
      )}
    </main>
  );
}
