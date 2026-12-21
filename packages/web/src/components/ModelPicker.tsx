// ModelPicker — the app's ONE model control (spec/14 § Model selector).
//
// It is used in two places: the new-chat setup row, where it picks the model a
// chat will START on, and the chat header's model crumb, where it changes the
// model a live chat runs on from its next turn (spec/04 § Model). Those are the
// same question asked twice, so they are the same control — a second pill built
// beside this one would drift in styling, in how it reports a catalogue error,
// and in which host's catalogue it reads.
//
// Deliberately NOT a native <select>: in the setup row it sits directly beside
// the custom folder pill, and native dropdown chrome next to a custom pill reads
// as two different apps.
//
// Open state is CONTROLLED by the caller. The new-chat row has three pop-ups
// that must be mutually exclusive, and only the caller knows about its
// siblings; owning `open` here would let two lists overlap.

import {
  anyProviderConnected,
  usePreferencesStore,
  modelCatalogHostId,
  useModelCatalog,
  type ModelOption,
} from '@patch/client';
import type { ReactNode, RefObject, JSX } from 'react';
import { Popover } from './Popover.js';
import {
  compactModelLabel,
  providerDescriptor,
  providerForModel,
  type ProviderId,
  errorCopy,
} from '@patch/wire';
import { modelSpentReason, useCredit } from '../lib/credit.js';
import { ErrorDetail } from './ErrorDetail.js';

export interface ModelPickerProps {
  /**
   * The model in force, as an id. `null` when there is none to name — the pill
   * then reads `placeholder` rather than inventing an id.
   */
  selected: string | null;
  /** The account the chat is locked to: credit is judged on it alone. */
  lockedAccountId?: string | null;
  onSelect: (modelId: string) => void;
  open: boolean;
  onToggle: () => void;
  /**
   * The anchor element's ref. Supplied by the caller because click-off
   * dismissal is coordinated across every open pop-up on the screen, which only
   * the caller can see (see `useDismissOnClickOff`).
   */
  anchorRef: RefObject<HTMLDivElement | null>;
  /** `data-testid` for the pill; the pop-up's ids are shared between callers. */
  testId: string;
  /**
   * `crumb` renders the pill as a header breadcrumb segment — the readout and
   * the control are one thing there (spec/14 § Chat panel header).
   */
  variant?: 'pill' | 'crumb';
  disabled?: boolean;
  placeholder?: string;
  /**
   * A line printed above the list, e.g. which turn a change will affect. The
   * chat header uses it while a turn is running; presenting a switch as instant
   * would misdescribe the reply streaming underneath it.
   */
  note?: string | null;
  /**
   * True while a chosen model is awaiting the host's confirmation. The pill
   * already reads the chosen model (the caller passes it as `selected`); this
   * only marks it as not-yet-settled.
   */
  pending?: boolean;
  /**
   * Text for the pill in place of the model's name — for a place that offers
   * the change as an action ("Change model", "More…") rather than reading the
   * model.
   */
  triggerLabel?: string;
  /** Glyph drawn before the name. */
  icon?: ReactNode;
  /**
   * True when the pill itself is what shows the chosen model — the new-chat
   * row draws it filled then, like a pressed chip, because no chip beside it
   * carries the choice.
   */
  active?: boolean;
  /**
   * Read the model by its short name ("Opus 5.5") — the composer's row has no
   * room for "Claude Opus 5.5", let alone a dated id (spec/14 § Composer).
   */
  compact?: boolean;
}

export function ModelPicker({
  selected,
  onSelect,
  open,
  onToggle,
  anchorRef,
  testId,
  variant = 'pill',
  disabled = false,
  placeholder = 'Choose a model…',
  note = null,
  pending = false,
  triggerLabel,
  icon,
  active = false,
  compact = false,
  lockedAccountId = null,
}: ModelPickerProps): JSX.Element {
  // The selectable models are LIVE: loaded from the host's catalogue, which
  // reads the backend's model list. NO baked-in array — that is what let the
  // picker go stale.
  const catalog = useModelCatalog();
  // Credit as a chat on the catalogue's host would be routed (its Bedrock accounts only).
  const credit = useCredit(modelCatalogHostId(), lockedAccountId);
  // A failed load carries the host's code (`oauth_unavailable`, `upstream`).
  // The pop-up reads the sentence; the code stays one click down.
  const problem = errorCopy.fromCode({ code: catalog.error }, 'models');
  // With no AI connected there is nothing to list, and the host's refusal is not news.
  // An ACP agent or a local model needs no account, so models the host does
  // list are shown whatever the accounts say.
  const noAccount = usePreferencesStore((s) => anyProviderConnected(s.shared)) === false;
  const noProvider = noAccount && catalog.models.length === 0;
  // The model always reads by its short name (`Opus 5`), the same one setup
  // and the chat header use — with or without a catalogue, which is absent
  // until an AI is connected. An id with no short form (a model retired since
  // the chat started, an unknown provider's id) shows as itself — surfaced,
  // never silently blanked.
  const catalogueLabel =
    selected === null ? undefined : catalog.models.find((m) => m.id === selected)?.label;
  const label = selected === null ? placeholder : compactModelLabel(selected, catalogueLabel);
  const rawId = selected !== null && label === selected;

  const groups = groupByProvider(catalog.models);

  const popup = !open ? null : (
    <Popover
      anchorRef={anchorRef}
      onClose={onToggle}
      role="listbox"
      testId="model-popup"
      className="model-popup"
    >
      {note !== null && catalog.status !== 'error' ? (
        <div className="model-popup-note" data-testid="model-popup-note">
          {note}
        </div>
      ) : null}
      {noProvider ? (
        <div className="model-popup-status" data-testid="model-popup-no-provider">
          Models appear once you connect a provider.
        </div>
      ) : catalog.status === 'error' ? (
        <div className="model-popup-status" data-testid="model-popup-error">
          <span>{problem.title.text}</span>
          <ErrorDetail detail={problem.detail} testId="model-popup-error-detail" />
        </div>
      ) : null}
      {!noProvider && catalog.status === 'ready'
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
      {!noProvider && catalog.status !== 'error' && catalog.models.length === 0 ? (
        <div className="model-popup-status" data-testid="model-popup-loading">
          Loading models…
        </div>
      ) : null}
      {groups.map((g) => {
        // A provider with no usage left says so once, not on every model.
        const reasons = g.models.map((m) =>
          modelSpentReason(m.id, credit.rows, credit.apiKeyProviders),
        );
        const groupReason =
          reasons.length > 0 && reasons[0] !== null && reasons.every((r) => r === reasons[0])
            ? reasons[0]
            : null;
        return (
          <div key={g.providerId} data-testid={`model-group-${g.providerId}`}>
            {groups.length > 1 ? <div className="model-group-label">{g.label}</div> : null}
            {groupReason !== null ? (
              <div className="model-popup-status" data-testid={`model-group-${g.providerId}-limit`}>
                {groupReason}
              </div>
            ) : (
              <ul className="model-popup-list">
                {g.models.map((m) => {
                  const reason = modelSpentReason(m.id, credit.rows, credit.apiKeyProviders);
                  const spent = reason !== null;
                  return (
                    <li key={m.id}>
                      <button
                        type="button"
                        className={`menu-item model-option ${m.id === selected ? 'selected' : ''} ${spent ? 'is-spent' : ''}`}
                        data-testid={`model-option-${m.id}`}
                        role="option"
                        aria-selected={m.id === selected}
                        aria-disabled={spent}
                        disabled={spent}
                        title={reason ?? undefined}
                        onClick={() => onSelect(m.id)}
                      >
                        <span className="model-option-name">{m.label}</span>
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
      })}
    </Popover>
  );

  const trigger = (
    <div className={`model-picker ${variant === 'crumb' ? 'as-crumb' : ''}`} ref={anchorRef}>
      <button
        type="button"
        className={`model-pill ${variant === 'crumb' ? 'as-crumb' : 'chip'} ${pending ? 'is-pending' : ''} ${active ? 'selected' : ''}`}
        data-testid={testId}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="model"
        disabled={disabled}
        onClick={onToggle}
      >
        {icon}
        <span className={`model-pill-label ${triggerLabel || compact || !rawId ? '' : 'mono'}`}>
          {triggerLabel ?? label}
        </span>
        <span className="model-pill-caret" aria-hidden>
          ▾
        </span>
      </button>
      {popup}
    </div>
  );
  return trigger;
}

/** The catalogue grouped by provider, the selected-first order kept inside each group. */
function groupByProvider(models: readonly ModelOption[]): {
  providerId: ProviderId;
  label: string;
  models: ModelOption[];
}[] {
  const order: ProviderId[] = [];
  const byId = new Map<ProviderId, ModelOption[]>();
  for (const m of models) {
    const id = providerForModel(m.id);
    if (!byId.has(id)) {
      byId.set(id, []);
      order.push(id);
    }
    byId.get(id)!.push(m);
  }
  return order.map((id) => ({
    providerId: id,
    label: id === 'codex' ? 'ChatGPT' : providerDescriptor(id).label,
    models: [...byId.get(id)!].sort(newestFirst),
  }));
}

/** "Opus 5.5" gives [5, 5]; a label with no number sorts after every numbered one. */
function versionOf(label: string): number[] {
  const m = /\d+(?:\.\d+)*/.exec(label);
  return m ? m[0].split('.').map(Number) : [];
}

function newestFirst(a: { label: string }, b: { label: string }): number {
  const x = versionOf(a.label);
  const y = versionOf(b.label);
  if (x.length === 0 || y.length === 0) return x.length === y.length ? 0 : x.length === 0 ? 1 : -1;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (y[i] ?? 0) - (x[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
