// Open a file (spec/15 § Files): a screen over whichever one opened it — a chat, a new chat or the Files tab —
// which it names in its params. A choice becomes a tab of that workspace.

import { useLocalSearchParams } from 'expo-router';
import React from 'react';
import { OpenFile } from '../src/components/files/OpenFile';
import { useGoBack } from '../src/lib/goBack';
import { parseSubject } from '../src/lib/workspace';

export default function OpenFileScreen(): React.ReactElement {
  const params = useLocalSearchParams<{
    kind: string;
    id?: string;
    hostId?: string;
    browse?: string;
    typing?: string;
  }>();
  const close = useGoBack('/(tabs)/chats');
  return (
    <OpenFile
      subject={parseSubject(params)}
      hostId={params.hostId}
      browse={params.browse}
      typing={params.typing === '1'}
      onClose={close}
    />
  );
}
