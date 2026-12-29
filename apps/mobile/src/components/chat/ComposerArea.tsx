import React from 'react';
import type { AgentEntry } from '@patch/wire';
import { Composer } from '../Composer';
import { AgentRow } from './AgentRow';
import { ChangeNotes } from '../ChangeNotes';
import { DecisionDock } from './decisions/DecisionDock';

export function ComposerArea({
  chatId,
  folder,
  agents,
}: {
  chatId: string;
  folder: string | undefined;
  agents: readonly AgentEntry[];
}): React.ReactElement {
  // How a card's buttons send what the composer holds with them.
  const submitRef = React.useRef<() => void>(() => {
    throw new Error('The composer has not mounted');
  });
  return (
    <>
      <DecisionDock chatId={chatId} submit={() => submitRef.current()} />
      <AgentRow agents={agents} />
      <ChangeNotes lane={chatId} />
      <Composer key={chatId} chatId={chatId} folder={folder} answersCards={{ submitRef }} />
    </>
  );
}
