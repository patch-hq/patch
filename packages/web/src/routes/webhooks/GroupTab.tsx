// A group's page: every request to any webhook in it as one log, and what listens on the group.

import { useState, type JSX } from 'react';
import { useGroupList } from './hooks.js';
import { Listening } from './Listening.js';
import { count } from './model.js';
import { PageHead } from './PageHead.js';
import { RequestLog, useTodayCount } from './RequestLog.js';
import { Segmented } from './Segmented.js';

const TABS = ['Requests', 'Listening'] as const;

export function GroupTab({ groupId }: { groupId: string }): JSX.Element {
  const { groups, loaded } = useGroupList();
  const group = groups.find((g) => g.id === groupId);
  const [tab, setTab] = useState<(typeof TABS)[number]>('Requests');
  const today = useTodayCount({ group: groupId });
  if (loaded && !group) {
    return (
      <main className="jl-page wh-page" data-testid="wh-gone">
        <p className="jl-empty">This group no longer exists</p>
      </main>
    );
  }
  return (
    <main className="jl-page wh-page" data-testid="wh-group-page">
      <PageHead
        crumb="Webhook group"
        title={group?.name ?? ''}
        aside={tab === 'Requests' && today !== undefined ? `${count(today)} today` : undefined}
      />
      <Segmented
        label="Group page"
        options={TABS}
        value={tab}
        onChange={(t) => setTab(t)}
        testId="wh-tabs"
      />
      {tab === 'Requests' ? (
        <RequestLog of={{ group: groupId }} />
      ) : (
        <Listening on={{ kind: 'group', id: groupId }} />
      )}
    </main>
  );
}
