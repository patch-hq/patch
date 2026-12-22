import { useState, type JSX } from 'react';
import {
  anyProviderConnected,
  modelSections,
  useChatStore,
  useHostModels,
  usePreferencesStore,
} from '@patch/client';
import { errorCopy } from '@patch/wire';
import { modelSpentReason, useCredit } from '../lib/credit.js';
import { ErrorDetail } from './ErrorDetail.js';
import { ModelSectionList } from './ModelSectionList.js';

interface ModelPopupProps {
  hostId: string | null;
  selected: string | null;
  lockedAccountId: string | null;
  note: string | null;
  onSelect: (modelId: string) => void;
}

/** The popover body: search, then Recent and the provider groups, or why there is no list. */
export function ModelPopup({
  hostId,
  selected,
  lockedAccountId,
  note,
  onSelect,
}: ModelPopupProps): JSX.Element {
  const catalog = useHostModels(hostId);
  const credit = useCredit(hostId, lockedAccountId);
  const [query, setQuery] = useState('');
  // Recent is read once, when the popup opens: choosing a model must not reorder the list under the pointer.
  const [chats] = useState(() => Object.values(useChatStore.getState().chats));
  const noAccount = usePreferencesStore((s) => anyProviderConnected(s.shared)) === false;
  const noProvider = noAccount && catalog.models.length === 0;
  const sections = hostId === null ? [] : modelSections(catalog.models, chats, hostId, query);

  const firstUsable = sections
    .flatMap((s) => s.models)
    .find((m) => modelSpentReason(m.id, credit.rows, credit.apiKeyProviders) === null);

  let body: JSX.Element;
  if (noProvider) {
    body = (
      <div className="model-popup-status" data-testid="model-popup-no-provider">
        Models appear once you connect a provider.
      </div>
    );
  } else if (catalog.status === 'error') {
    const problem = errorCopy.fromCode({ code: catalog.error }, 'models');
    body = (
      <div className="model-popup-status model-popup-error" data-testid="model-popup-error">
        <span>{problem.title.text}</span>
        <button type="button" className="set-link model-retry" onClick={catalog.reload}>
          Retry
        </button>
        <ErrorDetail detail={problem.detail} testId="model-popup-error-detail" />
      </div>
    );
  } else if (catalog.models.length === 0) {
    body = (
      <div className="model-popup-status" data-testid="model-popup-loading">
        Loading models…
      </div>
    );
  } else if (sections.length === 0) {
    body = (
      <div className="model-popup-status" data-testid="model-popup-empty">
        No models match
      </div>
    );
  } else {
    body = (
      <ModelSectionList
        sections={sections}
        selected={selected}
        credit={credit}
        onSelect={onSelect}
      />
    );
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
      <div className="model-scroll">
        {note !== null && catalog.status !== 'error' ? (
          <div className="model-popup-note" data-testid="model-popup-note">
            {note}
          </div>
        ) : null}
        {body}
        {catalog.status === 'ready' && !noProvider
          ? (catalog.backendErrors ?? []).map((e) => {
              const h = errorCopy.fromCode({ code: e.code, message: e.message }, 'models');
              return (
                <div
                  key={e.backend}
                  className="model-popup-status"
                  data-testid={`model-popup-backend-error-${e.backend}`}
                >
                  <span>
                    {e.backend}: {h.title.text}
                  </span>
                  <ErrorDetail
                    detail={h.detail}
                    testId={`model-popup-backend-error-detail-${e.backend}`}
                  />
                </div>
              );
            })
          : null}
      </div>
    </>
  );
}
