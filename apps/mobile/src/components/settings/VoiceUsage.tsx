// What voice has used across every host (Settings → Voice calls → Usage).

import { usePresenceStore } from '@patch/client';
import React from 'react';
import { count } from '@patch/wire';
import { Row } from '../ui/Row';
import { Disclosure } from './ui';

const fmtInt = (n: number): string => Math.round(n).toLocaleString('en-GB');

type VoiceUsage = NonNullable<
  ReturnType<typeof usePresenceStore.getState>['hosts'][string]['host']
>['voiceUsage'];

/** What voice has used across every host: tokens, ElevenLabs credits, and the plan. */
function UsageRows({ usages }: { usages: NonNullable<VoiceUsage>[] }): React.ReactElement {
  const sum = (f: (u: NonNullable<VoiceUsage>) => number | undefined): number =>
    usages.reduce((n, u) => n + (f(u) ?? 0), 0);
  const plan = usages.find((u) => u.elevenLabsPlan !== undefined)?.elevenLabsPlan;
  const line = (c: number, t: number, cr: number, sub: number): string =>
    `${count(c, 'call')} · ${fmtInt(t)} tokens · ${fmtInt(cr)} ElevenLabs credits${
      sub > 0 ? ` · ${fmtInt(sub)} Claude subscription tokens` : ''
    }`;
  return (
    <>
      <Row
        title="This month"
        testID="voice-usage-month"
        subtitle={line(
          sum((u) => u.monthCalls),
          sum((u) => u.monthTokens),
          sum((u) => u.monthCredits),
          sum((u) => u.monthSubscriptionTokens),
        )}
      />
      <Row
        title="In all"
        testID="voice-usage-all"
        subtitle={line(
          sum((u) => u.allCalls),
          sum((u) => u.allTokens),
          sum((u) => u.allCredits),
          sum((u) => u.allSubscriptionTokens),
        )}
      />
      {plan ? (
        <Row
          title="ElevenLabs plan"
          testID="voice-usage-plan"
          subtitle={`${fmtInt(plan.used)} of ${fmtInt(plan.limit)} credits used`}
        />
      ) : null}
    </>
  );
}

export function VoiceUsage(): React.ReactElement | null {
  const hosts = usePresenceStore((s) => s.hosts);
  const usages = Object.values(hosts).flatMap((h) =>
    h.host?.voiceUsage ? [h.host.voiceUsage] : [],
  );
  if (usages.length === 0) return null;
  const monthCalls = usages.reduce((n, u) => n + u.monthCalls, 0);
  return (
    <Disclosure
      title="Usage"
      summary={`${count(monthCalls, 'call')} this month`}
      testID="voice-usage"
    >
      <UsageRows usages={usages} />
    </Disclosure>
  );
}
