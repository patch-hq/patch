import { useRef, type JSX } from 'react';
import { Link } from 'react-router-dom';
import { AccountUsageStrip } from '../../components/AccountUsageStrip.js';
import { CONNECT_PATH, providerNameForModel } from '../../components/ClaudeDisconnectedBanner.js';
import { HostPicker } from '../../components/HostPicker.js';
import { pathOf } from '../../layout/tabKinds.js';
import { useOpenable } from '../../lib/useOpenable.js';
import { hostNameOf, useChatStore } from '@patch/client';
import { useDraftTaskStore } from '../../stores/draftTaskStore.js';
import { useChosenTask } from './useChosenTask.js';
import { ModelRow } from './ModelRow.js';
import { ProjectRow } from './ProjectRow.js';
import type { FolderChoice } from './useFolderChoice.js';
import type { ModelChoice } from './useModelChoice.js';

/** The chat a linked draft continues, opened like any other chat link. */
function ContinuesLink({ chatId }: { chatId: string }): JSX.Element {
  const name = useChatStore((s) => s.chats[chatId]?.name ?? null);
  const ref = { kind: 'chat', chatId } as const;
  const { menu, ...handlers } = useOpenable(ref);
  return (
    <>
      <a href={pathOf(ref)} {...handlers}>
        {name ?? 'New chat'}
      </a>
      {menu}
    </>
  );
}

interface SetupRowProps {
  draftId: string;
  folder: FolderChoice;
  model: ModelChoice;
  /** The chat this draft continues, for a draft made by "continue on another provider". */
  continuedFrom: string | undefined;
  /** The folder and model pop-ups are mutually exclusive: one open list at a time. */
  openPicker: 'folder' | 'model' | null;
  setOpenPicker: (open: 'folder' | 'model' | null) => void;
  onChooseFolder: (path: string) => void;
  /** What the folder picker's search box opens holding. */
  folderSeed: string;
}

/** One labelled row per decision, in the order taken: host, project, model, account; a row with nothing to decide is absent. */
export function SetupRow({
  draftId,
  folder: f,
  model: m,
  continuedFrom,
  openPicker,
  setOpenPicker,
  onChooseFolder,
  folderSeed,
}: SetupRowProps): JSX.Element {
  const chosenTask = useChosenTask(draftId);
  const folderAnchorRef = useRef<HTMLDivElement | null>(null);
  const modelAnchorRef = useRef<HTMLDivElement | null>(null);
  const modelOpen = openPicker === 'model';
  return (
    <div className="new-chat-setup" data-testid="new-chat-setup">
      {m.signedOut ? (
        <p className="new-chat-setup-reason" data-testid="new-chat-setup-reason" role="status">
          <Link to={CONNECT_PATH}>
            {m.noAI ? 'Connect a provider' : `Sign in to ${providerNameForModel(m.effectiveModel)}`}
          </Link>{' '}
          to send.
        </p>
      ) : null}
      <div className="new-chat-setup-grid" data-testid="new-chat-setup-grid">
        {chosenTask !== undefined ? (
          <>
            <span className="new-chat-setup-label">Task</span>
            <div className="new-chat-setup-row" data-testid="new-chat-task">
              <span className="chip folder-quick selected task-chip">
                {chosenTask.name}
                <button
                  type="button"
                  className="task-chip-x"
                  data-testid="new-chat-task-clear"
                  aria-label="Not in a task"
                  onClick={() => useDraftTaskStore.getState().setDraftTask(draftId, null)}
                >
                  ×
                </button>
              </span>
            </div>
          </>
        ) : null}
        {continuedFrom !== undefined ? (
          <>
            <span className="new-chat-setup-label">Continues</span>
            <div className="new-chat-setup-row" data-testid="new-chat-continues">
              <ContinuesLink chatId={continuedFrom} />
            </div>
          </>
        ) : null}
        {f.hosts.length > 1 ? (
          <>
            <span className="new-chat-setup-label">Host</span>
            <div className="new-chat-setup-row new-chat-hosts" data-testid="new-chat-hosts">
              <HostPicker
                hosts={f.hosts.flatMap((m) => {
                  const label = hostNameOf(m);
                  return label === null ? [] : [{ hostId: m.hostId, label, online: m.online }];
                })}
                selected={f.pickerHostId}
                onSelect={f.chooseMachine}
                testId="new-chat-host"
              />
            </div>
          </>
        ) : null}
        <ProjectRow
          choice={f}
          open={openPicker === 'folder'}
          setOpen={(open) => setOpenPicker(open ? 'folder' : null)}
          anchorRef={folderAnchorRef}
          onChoose={onChooseFolder}
          seed={folderSeed}
        />
        {m.noAI ? null : (
          <ModelRow
            model={m}
            open={modelOpen}
            setOpen={(open) => setOpenPicker(open ? 'model' : null)}
            anchorRef={modelAnchorRef}
          />
        )}
        {m.accounts.choosable ? (
          <>
            <span className="new-chat-setup-label">Account</span>
            <div
              className="new-chat-setup-row"
              role="radiogroup"
              aria-label="Account"
              data-testid="new-chat-account"
            >
              {m.accounts.options.map((o) => (
                <button
                  key={o.id ?? 'automatic'}
                  type="button"
                  role="radio"
                  className={`chip folder-quick ${m.accounts.pinned === o.id ? 'selected' : ''}`}
                  data-testid={o.id === null ? 'new-chat-account-auto' : `new-chat-account-${o.id}`}
                  aria-checked={m.accounts.pinned === o.id}
                  onClick={() => m.chooseAccount(o.id)}
                >
                  {o.label}
                  {o.detail ? <span className="new-chat-usage-backend"> · {o.detail}</span> : null}
                </button>
              ))}
              {m.accounts.pinned === null && m.accounts.automaticOn !== undefined ? (
                <span className="new-chat-setup-hint" data-testid="new-chat-account-starts-on">
                  Starts on {m.accounts.automaticOn}
                </span>
              ) : null}
            </div>
          </>
        ) : null}
      </div>
      <AccountUsageStrip hostId={f.pickerHostId} />
    </div>
  );
}
