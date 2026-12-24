// How Settings names and orders hosts, and the one-line notice a card can carry.

import { type HostPresence, hostNameOf } from '@patch/client';
import React from 'react';
import { useTheme } from '../../lib/theme';
import { Row } from '../ui/Row';

/** A host with the name the hosts list gave it. */
export interface NamedHost {
  host: HostPresence;
  name: string;
}

/** The named hosts in a stable order: by name. An unnamed host is left out, never shown as its id. */
export function sortedHosts(hosts: Record<string, HostPresence>): NamedHost[] {
  return Object.values(hosts)
    .flatMap((host) => {
      const name = hostNameOf(host);
      return name === null ? [] : [{ host, name }];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** That one line, as the only row of a card. */
export function NoticeRow({ text, testID }: { text: string; testID?: string }): React.ReactElement {
  const colors = useTheme();
  return <Row testID={testID} title={text} titleColor={colors.ink3} />;
}
