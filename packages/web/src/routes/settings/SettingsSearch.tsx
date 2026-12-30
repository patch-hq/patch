// Search over every setting (spec/14 § `/settings` details → Search): the field under the Settings
// title, and the results that stand in for the page list while it holds something.

import { usePreference } from '@patch/client';
import { highlightRanges } from '@patch/wire';
import { searchSettings, settingsTerms, type SettingsHit } from '@patch/wire/settings';
import { Search, X } from 'lucide-react';
import { useRef, useState, type JSX } from 'react';
import { Marked } from '../../components/search/Marked.js';
import { ACTIONS } from '../../lib/keymap.js';
import { actionVisible } from '../../lib/shortcuts.js';
import { useSettingsPlatform } from './SettingsPageView.js';

export function SettingsSearchField({
  query,
  onChange,
}: {
  query: string;
  onChange: (query: string) => void;
}): JSX.Element {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="set-search">
      <Search size={16} aria-hidden />
      <input
        ref={input}
        type="search"
        aria-label="Search settings"
        placeholder="Search settings"
        data-testid="settings-search"
        value={query}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || query === '') return;
          e.preventDefault();
          e.stopPropagation();
          onChange('');
        }}
      />
      {query === '' ? null : (
        <button
          type="button"
          aria-label="Clear search"
          data-testid="settings-search-clear"
          onClick={() => {
            onChange('');
            input.current?.focus();
          }}
        >
          <X size={16} aria-hidden />
        </button>
      )}
    </div>
  );
}

export function SettingsSearchResults({
  query,
  current,
  onSelect,
}: {
  query: string;
  /** The page on screen. */
  current: string;
  onSelect: (hit: SettingsHit) => void;
}): JSX.Element {
  const platform = useSettingsPlatform();
  const settings = usePreference((p) => p);
  const [picked, setPicked] = useState<string | null>(null);
  const terms = settingsTerms(query);
  const hits = searchSettings(query, platform, settings, {
    'shortcuts-list': ACTIONS.filter((a) => actionVisible(a.id, settings)).map((a) => a.label),
  });
  if (hits.length === 0) {
    return (
      <p className="set-search-none" role="status" data-testid="settings-search-none">
        No setting matches “{query.trim()}”
      </p>
    );
  }
  return (
    <div className="set-results" data-testid="settings-search-results">
      {hits.map((hit) => {
        const key = `${hit.pageId}/${hit.setting ?? ''}/${hit.title}`;
        const on = key === picked && hit.pageId === current;
        return (
          <button
            key={key}
            type="button"
            className={on ? 'on' : undefined}
            aria-label={hit.detail === '' ? hit.title : `${hit.title}, ${hit.detail}`}
            aria-current={on ? 'location' : undefined}
            data-testid="settings-search-hit"
            onClick={() => {
              setPicked(key);
              onSelect(hit);
            }}
          >
            <span className="set-result-title">
              <Marked text={hit.title} ranges={highlightRanges(hit.title, terms)} />
            </span>
            <span className="set-result-detail">
              <Marked text={hit.detail} ranges={highlightRanges(hit.detail, terms)} />
            </span>
          </button>
        );
      })}
    </div>
  );
}
