import React from 'react';
import { Clock, ListPlus, Send, Zap } from 'lucide-react-native';
import { AnchoredMenu, type AnchoredMenuEntry } from '../AnchoredMenu';
import type { PopoverControl } from '../ui/Popover';
import { ScheduleSheet } from './ScheduleSheet';
import type { SendPipeline } from './useSendPipeline';

type Menu = NonNullable<SendPipeline['menu']>;

/** Long-press on Send: the other ways to send, as on desktop's send menu. */
export function SendMenu({
  of,
  menu,
  send,
}: {
  of: PopoverControl;
  menu: Menu;
  send: SendPipeline;
}): React.ReactElement {
  const [scheduling, setScheduling] = React.useState(false);
  const items: AnchoredMenuEntry[] = [
    {
      id: 'after-turn',
      label: 'Send after this turn',
      icon: Send,
      disabled: menu.empty,
      testID: 'send-menu-after-turn',
    },
    ...(menu.canInterrupt
      ? [
          {
            id: 'interrupt',
            label: 'Interrupt and send',
            icon: Zap,
            disabled: menu.empty,
            testID: 'send-menu-interrupt',
          },
        ]
      : []),
    ...(menu.canSchedule
      ? [{ id: 'schedule', label: 'Schedule…', icon: Clock, testID: 'send-menu-schedule' }]
      : []),
    ...(menu.canTodo
      ? [
          { divider: true as const },
          { id: 'todo', label: 'Add to todo list', icon: ListPlus, testID: 'send-menu-todo' },
        ]
      : []),
  ];
  return (
    <>
      <AnchoredMenu
        of={of}
        items={items}
        onSelect={(id) => {
          if (id === 'after-turn') send.sendDraft({ afterTurn: true });
          else if (id === 'interrupt') send.sendDraft({ interrupt: true });
          else if (id === 'schedule') setScheduling(true);
          else if (id === 'todo') void send.addToTodo();
        }}
      />
      <ScheduleSheet
        visible={scheduling}
        onClose={() => setScheduling(false)}
        onPick={(at) => {
          void send.schedule(at).then((ok) => {
            if (ok) setScheduling(false);
          });
        }}
      />
    </>
  );
}
