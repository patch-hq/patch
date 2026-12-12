import { useRef, type JSX } from 'react';
import { Link } from 'react-router-dom';
import { providerForModel } from '@patch/wire';
import { AccountUsageStrip } from '../../components/AccountUsageStrip.js';
import { CONNECT_PATH, providerNameForModel } from '../../components/ClaudeDisconnectedBanner.js';
import { HostPicker } from '../../components/HostPicker.js';
import { pathOf } from '../../layout/tabKinds.js';
import { useDismissOnClickOff } from '../../lib/dismissOnClickOff.js';
import { useOpenable } from '../../lib/useOpenable.js';
import { usePopupPlacement } from '../../lib/popupPlacement.js';
import { useChatStore } from '../../stores/chatStore.js';
import { hostNameOf } from '../../stores/presenceStore.js';
import { useTasksStore } from '../../stores/tasksStore.js';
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
  const modelPlacement = usePopupPlacement(modelAnchorRef, modelOpen);
  // A press anywhere outside the open picker closes it and selects nothing.
  useDismissOnClickOff(openPicker !== null, [folderAnchorRef, modelAnchorRef], () =>
    setOpenPicker(null),
  );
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
                  onClick={() => useTasksStore.getState().setDraftTask(draftId, null)}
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
                hosts={f.hosts.map((m) => ({
                  hostId: m.hostId,
                  label: hostNameOf(m, m.hostId),
                  online: m.online,
                }))}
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
            placement={modelPlacement}
          />
        )}
        {m.preferableAccounts.length > 1 ? (
          <>
            <span className="new-chat-setup-label">Account</span>
            <div
              className="new-chat-setup-row"
              role="radiogroup"
              aria-label="Account"
              data-testid="new-chat-account"
            >
              <button
                type="button"
                role="radio"
                className={`chip folder-quick ${m.preferredAccountId === null ? 'selected' : ''}`}
                data-testid="new-chat-account-auto"
                aria-checked={m.preferredAccountId === null}
                onClick={() => m.chooseAccount(null)}
              >
                Auto
              </button>
              {m.preferableAccounts.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  role="radio"
                  className={`chip folder-quick ${m.preferredAccountId === a.id ? 'selected' : ''}`}
                  data-testid={`new-chat-account-${a.id}`}
                  aria-checked={m.preferredAccountId === a.id}
                  onClick={() => m.chooseAccount(a.id)}
                >
                  {a.label}
                </button>
              ))}
            </div>
          </>
        ) : null}
      </div>
      <AccountUsageStrip
        providerId={providerForModel(m.effectiveModel)}
        hostId={f.pickerHostId}
        usedAccountId={m.usedAccountId}
        onSelect={m.chooseAccount}
      />
    </div>
  );
}
