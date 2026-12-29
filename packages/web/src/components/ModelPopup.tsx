import { useState, type JSX, type ReactNode } from 'react';
import {
  anyProviderConnected,
  modelErrorCopy,
  modelSections,
  useChatStore,
  useHostModels,
  usePreferencesStore,
  usePushWait,
  withSelected,
} from '@patch/client';
import { compactModelLabel } from '@patch/wire';
import { modelSpentReason, useCredit } from '../lib/credit.js';
import { ErrorDetail } from './ErrorDetail.js';

interface ModelPopupProps {
  hostId: string | null;
  selected: string | null;
  lockedAccountId: string | null;
  note: string | null;
  onSelect: (modelId: string) => void;
  /** A first choice that stores no model, ticked while `selected` is null. Always shown, whatever the list is doing. */
  lead?: { label: string; onPick: () => void } | undefined;
  /** Grey out models whose provider is out of credit. A job runs later, when the limit may have reset, so it leaves them choosable. */
  withholdSpent?: boolean;
}

function Status({ testId, children }: { testId: string; children: ReactNode }): JSX.Element {
  return (
    <div className="model-popup-status" data-testid={testId}>
      {children}
    </div>
  );
}

function ModelsLoading(): JSX.Element {
  return <Status testId="model-popup-loading">{usePushWait('Loading models…')}</Status>;
}

/** The popover body: search, then Recent and the provider groups, or why there is no list. */
export function ModelPopup({
  hostId,
  selected,
  lockedAccountId,
  note,
  onSelect,
  lead,
  withholdSpent = true,
}: ModelPopupProps): JSX.Element {
  const catalog = useHostModels(hostId);
  const credit = useCredit(hostId, lockedAccountId);
  const [query, setQuery] = useState('');
  // Recent is read once, when the popup opens: choosing a model must not reorder the list under the pointer.
  const [chats] = useState(() => Object.values(useChatStore.getState().chats));
  const noAccount = usePreferencesStore((s) => anyProviderConnected(s.shared)) === false;
  const noProvider = noAccount && catalog.models.length === 0;
  const sections =
    hostId === null
      ? []
      : modelSections(withSelected(catalog.models, selected), chats, hostId, query);
  const reasonOf = (id: string): string | null =>
    withholdSpent ? modelSpentReason(id, credit.rows, credit.apiKeyProviders) : null;
  const firstUsable = sections.flatMap((s) => s.models).find((m) => reasonOf(m.id) === null);

  let body: JSX.Element | JSX.Element[];
  if (noProvider) {
    body = (
      <Status testId="model-popup-no-provider">Models appear once you connect a provider.</Status>
    );
  } else if (catalog.status === 'error') {
    const problem = modelErrorCopy(catalog.error);
    body = (
      <div className="model-popup-status model-popup-error" data-testid="model-popup-error">
        <span>{problem.text}</span>
        <button type="button" className="set-link model-retry" onClick={catalog.reload}>
          Retry
        </button>
        <ErrorDetail detail={problem.detail} testId="model-popup-error-detail" />
      </div>
    );
  } else if (catalog.models.length === 0) {
    body =
      catalog.status === 'ready' ? (
        <Status testId="model-popup-empty">This host offers no models</Status>
      ) : (
        <ModelsLoading />
      );
  } else if (sections.length === 0) {
    body = <Status testId="model-popup-empty">No models match</Status>;
  } else {
    body = sections.map((s) => {
      const reasons = s.models.map((m) => reasonOf(m.id));
      const sectionReason =
        s.key !== 'recent' && reasons[0] != null && reasons.every((r) => r === reasons[0])
          ? reasons[0]
          : null;
      return (
        <div key={s.key} data-testid={`model-group-${s.key}`}>
          <div className="model-group-label">{s.label}</div>
          {sectionReason !== null ? (
            <Status testId={`model-group-${s.key}-limit`}>{sectionReason}</Status>
          ) : (
            <ul className="model-popup-list">
              {s.models.map((m, i) => {
                const reason = reasons[i] ?? null;
                return (
                  <li key={m.id}>
                    <button
                      type="button"
                      className={`menu-item model-option ${m.id === selected ? 'selected' : ''} ${reason !== null ? 'is-spent' : ''}`}
                      data-testid={`${s.key === 'recent' ? 'model-recent' : 'model-option'}-${m.id}`}
                      role="option"
                      aria-selected={m.id === selected}
                      disabled={reason !== null}
                      title={reason ?? undefined}
                      onClick={() => onSelect(m.id)}
                    >
                      <span className="model-option-name">{compactModelLabel(m.id, m.label)}</span>
                      {reason !== null ? (
                        <span
                          className="model-option-reason"
                          data-testid={`model-option-reason-${m.id}`}
                        >
                          {reason}
                        </span>
                      ) : null}
                      {m.id === selected ? (
                        <span className="model-option-check" aria-hidden>
                          ✓
                        </span>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      );
    });
  }

  return (
    <>
      <div className="model-search">
        <input
          className="model-search-input"
          type="text"
          placeholder="Search models"
          aria-label="Search models"
          data-testid="model-search"
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && firstUsable) onSelect(firstUsable.id);
          }}
        />
      </div>
      {lead === undefined ? null : (
        <div className="model-lead">
          <button
            type="button"
            className={`menu-item model-option ${selected === null ? 'selected' : ''}`}
            data-testid="model-lead"
            role="option"
            aria-selected={selected === null}
            onClick={lead.onPick}
          >
            <span className="model-option-name">{lead.label}</span>
            {selected === null ? (
              <span className="model-option-check" aria-hidden>
                ✓
              </span>
            ) : null}
          </button>
        </div>
      )}
      <div className="model-scroll">
        {note !== null && catalog.status !== 'error' ? (
          <div className="model-popup-note" data-testid="model-popup-note">
            {note}
          </div>
        ) : null}
        {body}
        {catalog.status === 'ready' && !noProvider
          ? (catalog.backendErrors ?? []).map((e) => {
              const h = modelErrorCopy(e.code, e.message);
              return (
                <Status key={e.backend} testId={`model-popup-backend-error-${e.backend}`}>
                  <span>
                    {e.backend}: {h.text}
                  </span>
                  <ErrorDetail
                    detail={h.detail}
                    testId={`model-popup-backend-error-detail-${e.backend}`}
                  />
                </Status>
              );
            })
          : null}
      </div>
    </>
  );
}
