// How Settings names and orders hosts, and the one-line notice a card can carry.

import React from 'react';
import { useTheme } from '../../lib/theme';
import { type HostPresence, hostNameOf } from '../../stores/presenceStore';
import { Row } from '../ui/Row';

/** The name a host goes by: its reported name, else its id. */
export function hostName(h: HostPresence): string {
  return hostNameOf(h, h.hostId);
}

/** Hosts in a stable order: by name. */
export function sortedHosts(hosts: Record<string, HostPresence>): HostPresence[] {
  return Object.values(hosts).sort((a, b) => hostName(a).localeCompare(hostName(b)));
}

/** That one line, as the only row of a card. */
export function NoticeRow({ text, testID }: { text: string; testID?: string }): React.ReactElement {
  const colors = useTheme();
  return <Row testID={testID} title={text} titleColor={colors.ink3} />;
}
