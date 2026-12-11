// The menus the composer opens from its buttons (spec/15 § Composer): add,
// account, mic, permission mode and effort, and the skill preview.

import React from 'react';
import { type Href } from 'expo-router';
import { AnchoredMenu } from '../AnchoredMenu';
import { AccountMenu } from '../AccountMenu';
import { SkillPreviewSheet } from '../SkillPreviewSheet';
import type { ChatRow } from '../../stores/types';
import type { NewChatSetup } from '../Composer';
import type { useAgentControls } from './useAgentControls';
import type { useComposerDictation } from './useComposerDictation';
import type { useComposerMenus } from './useComposerMenus';

export interface MenusProps {
  row: ChatRow | undefined;
  setup?: NewChatSetup;
  agent: ReturnType<typeof useAgentControls>;
  dictation: ReturnType<typeof useComposerDictation>;
  menus: ReturnType<typeof useComposerMenus>;
  addMenuOpen: boolean;
  setAddMenuOpen(open: boolean): void;
  onAdd(id: string): void;
}

export function ComposerMenus(props: MenusProps): React.ReactElement {
  const { row, setup, agent, dictation, menus, addMenuOpen, setAddMenuOpen } = props;
  const { accountMenuOpen, setAccountMenuOpen, accountBackend, chatModel, accountSelected } = agent;
  const { modeMenuOpen, setModeMenuOpen, modeItems, onModeSelect } = agent;
  const { effortMenuOpen, setEffortMenuOpen, effortItems, onEffortSelect, onAccountSelect } = agent;
  const { micMenuOpen, setMicMenuOpen, startDictMode, router } = dictation;
  const { previewSkill, setPreviewSkill, skillFrontmatter, skillPaths } = menus;
  return (
    <>
      <AnchoredMenu
        visible={addMenuOpen}
        items={[
          { id: 'skill', label: 'Skill', testID: 'add-menu-skill' },
          { id: 'camera', label: 'Take photo', testID: 'add-menu-camera' },
          { id: 'image', label: 'Photo or image', testID: 'add-menu-image' },
          { id: 'file', label: 'Any file', testID: 'add-menu-file' },
          { id: 'sketch', label: 'Sketch', testID: 'add-menu-sketch' },
        ]}
        onSelect={(id) => {
          setAddMenuOpen(false);
          props.onAdd(id);
        }}
        onDismiss={() => setAddMenuOpen(false)}
        placement="bottom"
        nonModal
      />
      <AccountMenu
        visible={accountMenuOpen}
        backendId={accountBackend}
        model={chatModel}
        hostId={setup ? setup.hostId : (row?.hostId ?? null)}
        selectedId={accountSelected}
        strategySelected={setup ? setup.accountId === null : false}
        onSelect={onAccountSelect}
        onDismiss={() => setAccountMenuOpen(false)}
      />
      <AnchoredMenu
        visible={micMenuOpen}
        items={[
          { id: 'keep-dictating', label: 'Keep dictating', testID: 'mic-menu-keep-dictating' },
          {
            id: 'dictation-settings',
            label: 'Dictation settings',
            testID: 'mic-menu-dictation-settings',
          },
        ]}
        onSelect={(id) => {
          setMicMenuOpen(false);
          if (id === 'keep-dictating') startDictMode();
          else if (id === 'dictation-settings') router.push('/settings/dictation' as Href);
        }}
        onDismiss={() => setMicMenuOpen(false)}
        placement="bottom"
        nonModal
      />
      <AnchoredMenu
        visible={modeMenuOpen}
        items={modeItems}
        onSelect={onModeSelect}
        onDismiss={() => setModeMenuOpen(false)}
        placement="bottom"
        // Modal's Android focus-steal would close the keyboard mid-type
        // (Todoist 6hfvvHWp6QqVjjQ6) — see AnchoredMenu's `nonModal` doc.
        nonModal
      />
      <AnchoredMenu
        visible={effortMenuOpen}
        items={effortItems}
        onSelect={onEffortSelect}
        onDismiss={() => setEffortMenuOpen(false)}
        placement="bottom"
        nonModal
      />
      <SkillPreviewSheet
        skill={previewSkill}
        frontmatter={skillFrontmatter}
        paths={skillPaths}
        hostId={row?.hostId ?? ''}
        onClose={() => setPreviewSkill(null)}
      />
    </>
  );
}
