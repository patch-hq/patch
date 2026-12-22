import type { JSX } from 'react';
import { compactModelLabel } from '@patch/wire';
import type { ModelSection } from '@patch/client';
import { modelSpentReason, type useCredit } from '../lib/credit.js';

interface ModelSectionListProps {
  sections: readonly ModelSection[];
  selected: string | null;
  credit: ReturnType<typeof useCredit>;
  onSelect: (modelId: string) => void;
}

export function ModelSectionList({
  sections,
  selected,
  credit,
  onSelect,
}: ModelSectionListProps): JSX.Element {
  const reasonOf = (id: string): string | null =>
    modelSpentReason(id, credit.rows, credit.apiKeyProviders);
  return (
    <>
      {sections.map((s) => {
        const reasons = s.models.map((m) => reasonOf(m.id));
        const sectionReason =
          s.key !== 'recent' && reasons[0] != null && reasons.every((r) => r === reasons[0])
            ? reasons[0]
            : null;
        return (
          <div key={s.key} data-testid={`model-group-${s.key}`}>
            <div className="model-group-label">{s.label}</div>
            {sectionReason !== null ? (
              <div className="model-popup-status" data-testid={`model-group-${s.key}-limit`}>
                {sectionReason}
              </div>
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
                        <span className="model-option-name">
                          {compactModelLabel(m.id, m.label)}
                        </span>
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
    </>
  );
}
