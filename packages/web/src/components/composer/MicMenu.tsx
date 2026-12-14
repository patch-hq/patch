import { useEffect, useState } from 'react';
import type { JSX, MouseEvent } from 'react';
import { Mic, Settings } from 'lucide-react';
import { errorCopy } from '@patch/wire';
import {
  listMics,
  loadMicDeviceId,
  saveMicDeviceId,
  systemDefaultMicName,
  type MicDevice,
} from '../../lib/micDevice.js';
import { useUiStore } from '../../stores/uiStore.js';
import { ContextMenu, useContextMenu, type ContextMenuItem } from '../ContextMenu.js';
import { choose } from '../../stores/choiceStore.js';

/** Right-click menu on the mic button: pick a microphone, keep dictating, dictation settings. */
export function useMicMenu(actions: { keepDictating(): void; openSettings(): void }): {
  openAt(e: MouseEvent): void;
  menu: JSX.Element;
} {
  const menu = useContextMenu();
  const [mics, setMics] = useState<MicDevice[]>([]);
  const [micId, setMicId] = useState(loadMicDeviceId);
  const [defaultMicName, setDefaultMicName] = useState<string | null>(null);
  useEffect(() => {
    if (!menu.anchor) return;
    setMicId(loadMicDeviceId());
    const onErr = (err: Error): void =>
      useUiStore.getState().pushError(errorCopy.title('micListFailed'), { detail: err });
    listMics().then(setMics, onErr);
    systemDefaultMicName().then(setDefaultMicName, onErr);
  }, [menu.anchor]);
  const pickMic = (id: string): void => {
    saveMicDeviceId(id);
    setMicId(id);
  };
  const items: ContextMenuItem[] = [
    {
      id: 'microphone',
      label: 'Microphone…',
      icon: <Mic size={14} aria-hidden />,
      run: () => {
        const all: MicDevice[] = [
          {
            id: '',
            label: defaultMicName ? `System default (${defaultMicName})` : 'System default',
          },
          ...mics,
        ];
        void choose({
          title: 'Microphone',
          options: all.map((m) => ({
            id: `mic-${m.id || 'default'}`,
            label: m.label,
            current: m.id === micId,
          })),
        }).then((r) => {
          if (r?.kind !== 'option') return;
          const m = all.find((x) => `mic-${x.id || 'default'}` === r.id);
          if (m) pickMic(m.id);
        });
      },
    },
    {
      id: 'keep-dictating',
      label: 'Keep dictating',
      icon: <Mic size={14} aria-hidden />,
      run: actions.keepDictating,
    },
    {
      id: 'dictation-settings',
      label: 'Dictation settings',
      icon: <Settings size={14} aria-hidden />,
      run: actions.openSettings,
    },
  ];
  return {
    openAt: menu.openAt,
    menu: (
      <ContextMenu
        anchor={menu.anchor}
        items={items}
        onClose={menu.close}
        label="Dictation"
        testId="mic-menu"
      />
    ),
  };
}
