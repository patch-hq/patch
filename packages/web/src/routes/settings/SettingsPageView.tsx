// One Settings page, drawn from its definition: title, intro, sections, and in
// each section the generic row for every entry the definition describes and
// the bespoke component for every custom one.

import { usePreference } from '@patch/client';
import type { JSX } from 'react';
import {
  entriesOf,
  isGeneric,
  SETTINGS,
  settingsPage,
  type SettingId,
  type ResolvedEntry,
  type ResolvedSection,
} from '@patch/wire/settings';
import { getDesktopBridge } from '../../lib/desktopBridge.js';
import { CUSTOM_ROWS } from './customRows.js';
import { GenericRow } from './rows/GenericRow.js';
import { PromptRow } from './rows/PromptRow.js';
import { SettingAnchor } from './SettingAnchor.js';
import { Group, SettingsPage } from './ui.js';

export function useSettingsPlatform(): 'web' | 'desktop' {
  return getDesktopBridge() === undefined ? 'web' : 'desktop';
}

function EntryRow({ id, entry }: ResolvedEntry): JSX.Element {
  if (isGeneric(entry)) return <GenericRow id={id} entry={entry} />;
  if (entry.kind === 'prompt') return <PromptRow entry={entry} />;
  const custom = CUSTOM_ROWS[id as keyof typeof CUSTOM_ROWS];
  if ('group' in custom) return <custom.group />;
  const Custom = custom;
  return <Custom />;
}

/** The rows for these entries, wherever they are drawn: the in-meeting settings use the Meetings page's own. */
export function SettingRows({ ids }: { ids: readonly SettingId[] }): JSX.Element {
  return (
    <>
      {ids.map((id) => (
        <EntryRow key={id} id={id} entry={SETTINGS[id]} />
      ))}
    </>
  );
}

/** A bespoke component that draws its own card and label, so it sits between the section's cards, not in one. */
function drawsOwnGroup(id: SettingId): boolean {
  return 'group' in CUSTOM_ROWS[id as keyof typeof CUSTOM_ROWS];
}

function SectionView({ section }: { section: ResolvedSection }): JSX.Element {
  const parts: JSX.Element[] = [];
  let rows: JSX.Element[] = [];
  const flush = (): void => {
    if (rows.length === 0) return;
    parts.push(
      <Group key={`card-${parts.length}`} label={parts.length === 0 ? section.title : undefined}>
        {rows}
      </Group>,
    );
    rows = [];
  };
  for (const e of section.entries) {
    const row = (
      <SettingAnchor key={e.id} id={e.id}>
        <EntryRow {...e} />
      </SettingAnchor>
    );
    if ((e.entry.kind === 'custom' || e.entry.kind === 'local') && drawsOwnGroup(e.id)) {
      flush();
      parts.push(row);
    } else {
      rows.push(row);
    }
  }
  flush();
  return <>{parts}</>;
}

/** A page's sections, without its title: the page draws them, and so does the Manager chat's options panel. */
export function SettingsSections({ pageId }: { pageId: string }): JSX.Element {
  const platform = useSettingsPlatform();
  const settings = usePreference((p) => p);
  return (
    <>
      {entriesOf(pageId, platform, settings).map((section, i) => (
        <SectionView key={i} section={section} />
      ))}
    </>
  );
}

export function SettingsPageView({ pageId }: { pageId: string }): JSX.Element {
  const page = settingsPage(pageId);
  if (page === undefined) throw new Error(`Unknown settings page "${pageId}"`);
  return (
    <SettingsPage
      title={page.title}
      intro={page.intro === '' ? undefined : page.intro}
      experimental={page.experimental !== undefined}
      testid={`settings-${page.id}`}
    >
      <SettingsSections pageId={page.id} />
    </SettingsPage>
  );
}
