// A file's ⋯ menu: favourite, rename and delete, the last two asking for what it needs (spec/15 § Files).

import { api, pathMoved, parentOf, setFavourite, useFavourites } from '@patch/client';
import React from 'react';
import { Text } from 'react-native';
import { MoreHorizontal } from 'lucide-react-native';
import { AnchoredMenu } from '../AnchoredMenu';
import { Dialog } from '../ui/Dialog';
import { SheetActions, SheetButton } from '../ui/SheetActions';
import { SheetHeader } from '../ui/SheetHeader';
import { baseName, childPath } from '../../lib/filePaths';
import { typography, useTheme } from '../../lib/theme';
import { useUiStore } from '../../stores/uiStore';
import { usePopover } from '../ui/Popover';
import { HeaderButton } from '../ScreenHeader';
import { NameDialog } from './NameDialog';

type Step = 'rename' | 'delete' | null;

export function FileMenu({
  hostId,
  path,
  onFind,
  onRenamed,
  onDeleted,
}: {
  hostId: string;
  path: string;
  /** Find in this file; absent for a picture. */
  onFind?: () => void;
  onRenamed(path: string): void;
  onDeleted(): void;
}): React.ReactElement {
  const colors = useTheme();
  const menu = usePopover();
  const [step, setStep] = React.useState<Step>(null);
  const favourite = useFavourites(hostId, 'file').includes(path);
  const favouritesFailed = (err: unknown): void =>
    useUiStore.getState().pushNotice('Favourites not saved', String(err));
  const [error, setError] = React.useState<string | null>(null);
  return (
    <>
      <HeaderButton
        ref={menu.ref}
        testID="file-menu"
        label="More"
        icon={<MoreHorizontal size={22} color={colors.ink} />}
        onPress={menu.open}
      />
      <AnchoredMenu
        of={menu}
        items={[
          ...(onFind ? [{ id: 'find', label: 'Find in file', testID: 'file-menu-find' }] : []),
          {
            id: 'favourite',
            label: favourite ? 'Remove from favourites' : 'Add to favourites',
            testID: 'file-menu-favourite',
          },
          { id: 'rename', label: 'Rename', testID: 'file-menu-rename' },
          { id: 'delete', label: 'Delete', destructive: true, testID: 'file-menu-delete' },
        ]}
        onSelect={(id) => {
          if (id === 'find') onFind?.();
          else if (id === 'favourite') {
            setFavourite(hostId, path, 'file', !favourite).catch(favouritesFailed);
          } else setStep(id === 'rename' ? 'rename' : 'delete');
        }}
      />
      {step === 'rename' ? (
        <NameDialog
          testID="file-rename"
          title="Rename"
          action="Rename"
          initial={baseName(path)}
          renaming
          onClose={() => setStep(null)}
          onSubmit={async (name) => {
            const to = childPath(parentOf(path), name);
            await api.hostFileRename(hostId, path, to);
            void pathMoved(hostId, path, to).catch(favouritesFailed);
            onRenamed(to);
          }}
        />
      ) : null}
      {step === 'delete' ? (
        <Dialog testID="file-delete" onClose={() => setStep(null)}>
          <SheetHeader title={`Delete ${baseName(path)}?`} />
          <Text style={{ ...typography.body, color: colors.ink2 }}>It cannot be undone.</Text>
          {error ? <Text style={{ ...typography.meta, color: colors.red }}>{error}</Text> : null}
          <SheetActions>
            <SheetButton label="Cancel" onPress={() => setStep(null)} />
            <SheetButton
              label="Delete"
              primary
              testID="file-delete-confirm"
              onPress={() =>
                void api
                  .hostFileDelete(hostId, path)

                  .then(
                    () => {
                      void pathMoved(hostId, path, null).catch(favouritesFailed);
                      onDeleted();
                    },
                    (err: unknown) => setError(err instanceof Error ? err.message : String(err)),
                  )
              }
            />
          </SheetActions>
        </Dialog>
      ) : null}
    </>
  );
}
