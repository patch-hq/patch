// Any Settings page, drawn from its definition (@patch/wire/settings): the frame with its title
// and intro, then each section as a card of rows. A setting the definition describes fully gets
// its generic row; a custom or local one gets the component the table names.

import { usePreference } from '@patch/client';
import React from 'react';
import { entriesOf, settingsPage, type SettingId } from '@patch/wire/settings';
import { SettingsSection } from '../SettingsSection';
import { CUSTOM_ROWS, OWN_CARD, type PhoneCustomId } from './customRows';
import { GenericRow } from './rows';
import { SettingAnchor } from './SettingAnchor';
import { SettingsPage } from './SettingsPage';
import { WithSettings } from './ui';

/** Drawn by the component itself: a custom row that is its own card or cards. */
const isOwnCard = (id: SettingId): boolean => OWN_CARD.has(id as PhoneCustomId);

export function SettingsPageView({ pageId }: { pageId: string }): React.ReactElement {
  const page = settingsPage(pageId);
  if (page === undefined) throw new Error(`settings: no page called ${pageId}`);
  return (
    <SettingsPage
      title={page.title}
      intro={page.intro}
      experimental={page.experimental !== undefined}
      testID={`settings-page-${page.id}`}
    >
      <WithSettings testID={page.id}>{() => <PageSections pageId={page.id} />}</WithSettings>
    </SettingsPage>
  );
}

/** A page's sections without the frame, for a panel that shows the same settings. */
export function PageSections({ pageId }: { pageId: string }): React.ReactElement {
  const settings = usePreference((p) => p);
  const sections = entriesOf(pageId, 'phone', settings);
  return (
    <>
      {sections.map((section, i) => {
        const rows = section.entries.map(({ id, entry }) => {
          if (entry.kind === 'custom' || entry.kind === 'local') {
            const Custom = CUSTOM_ROWS[id as PhoneCustomId];
            return (
              <SettingAnchor key={id} id={id}>
                <Custom />
              </SettingAnchor>
            );
          }
          return (
            <SettingAnchor key={id} id={id}>
              <GenericRow id={id} entry={entry} settings={settings} />
            </SettingAnchor>
          );
        });
        const own = section.entries.every(({ id }) => isOwnCard(id));
        return own ? (
          <React.Fragment key={i}>{rows}</React.Fragment>
        ) : (
          <SettingsSection key={i} title={section.title} testID={`settings-${pageId}-${i}`}>
            {rows}
          </SettingsSection>
        );
      })}
    </>
  );
}
