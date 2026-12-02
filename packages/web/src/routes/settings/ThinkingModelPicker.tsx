// The Local voice agent's Thinking model (spec/14 § Voice): one group per
// provider. A provider with a key shows its recommended models, the chosen one
// marked, and the rest of its list behind Show all N; one without a key is a
// single disabled row that opens Settings → Connected services.

import { useState, type JSX } from 'react';
import { type LocalModelGroup, type LocalModelChoice } from '@patch/wire/audio';
import { useUiStore } from '../../stores/uiStore.js';
import { Pills } from './ui.js';

type Chosen = { provider: string; id: string };

function GroupModels({
  group,
  chosen,
  disabled,
  onSelect,
}: {
  group: LocalModelGroup;
  chosen: Chosen;
  disabled: boolean;
  onSelect: (m: LocalModelChoice) => void;
}): JSX.Element {
  const [all, setAll] = useState(false);
  const shown = all ? [...group.recommended, ...group.rest] : group.recommended;
  const byId = new Map(shown.map((m) => [m.id, m]));
  const value = chosen.provider === group.provider ? chosen.id : undefined;
  return (
    <>
      {shown.length > 0 ? (
        <Pills
          label={`${group.label} models`}
          options={shown.map((m) => m.id)}
          labels={Object.fromEntries(
            shown.map((m) => [
              m.id,
              m.unavailable === undefined ? m.label : `${m.label} (unavailable)`,
            ]),
          )}
          value={value}
          disabled={disabled}
          testid={`voice-local-model-${group.provider}`}
          onChange={(id) => onSelect(byId.get(id)!)}
        />
      ) : null}
      {group.rest.length > 0 ? (
        <button
          type="button"
          className="set-link"
          data-testid={`voice-local-model-${group.provider}-all`}
          onClick={() => setAll(!all)}
        >
          {all ? 'Show fewer' : `Show all ${group.recommended.length + group.rest.length}`}
        </button>
      ) : null}
    </>
  );
}

export function ThinkingModelPicker({
  groups,
  chosen,
  disabled,
  onSelect,
}: {
  groups: LocalModelGroup[];
  chosen: Chosen;
  disabled: boolean;
  onSelect: (m: LocalModelChoice) => void;
}): JSX.Element {
  return (
    <div className="set-models" data-testid="voice-local-model">
      {groups.map((g) => (
        <div
          key={g.provider}
          className="set-models-group"
          data-testid={`voice-local-model-group-${g.provider}`}
        >
          <span className="set-models-name">{g.label}</span>
          {g.note === null ? null : (
            <span className="set-sub-line" data-testid={`voice-local-model-${g.provider}-note`}>
              {g.note}
            </span>
          )}
          <GroupModels group={g} chosen={chosen} disabled={disabled} onSelect={onSelect} />
          {g.keyed ? null : (
            <button
              type="button"
              className="set-link set-models-addkey"
              data-testid={`voice-local-model-${g.provider}-addkey`}
              onClick={() => useUiStore.getState().requestSettingsPage(g.setup.page)}
            >
              {g.setup.text}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
