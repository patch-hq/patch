// A folder's ⋯ menu: new file, new folder, and keeping it in Favourites (spec/15 § Files).

import { api, setFavourite, useFavourites } from '@patch/client';
import React from 'react';
import { MoreHorizontal } from 'lucide-react-native';
import { AnchoredMenu } from '../AnchoredMenu';
import { childPath } from '../../lib/filePaths';
import { useTheme } from '../../lib/theme';
import { useUiStore } from '../../stores/uiStore';
import { usePopover } from '../ui/Popover';
import { HeaderButton } from '../ScreenHeader';
import { NameDialog } from './NameDialog';
import { NewFileDialog } from './NewFileDialog';

type Step = 'file' | 'folder' | null;

export function FolderMenu({
  hostId,
  path,
  onCreated,
}: {
  hostId: string;
  path: string;
  onCreated(hostId: string, path: string, kind: 'file' | 'dir'): void;
}): React.ReactElement {
  const colors = useTheme();
  const menu = usePopover();
  const [step, setStep] = React.useState<Step>(null);
  const favourite = useFavourites(hostId, 'dir').includes(path);
  return (
    <>
      <HeaderButton
        ref={menu.ref}
        testID="folder-menu"
        label="More"
        icon={<MoreHorizontal size={22} color={colors.ink} />}
        onPress={menu.open}
      />
      <AnchoredMenu
        of={menu}
        items={[
          { id: 'file', label: 'New file', testID: 'folder-menu-file' },
          { id: 'folder', label: 'New folder', testID: 'folder-menu-folder' },
          {
            id: 'favourite',
            label: favourite ? 'Remove from favourites' : 'Add to favourites',
            testID: 'folder-menu-favourite',
          },
        ]}
        onSelect={(id) => {
          if (id === 'favourite') {
            setFavourite(hostId, path, 'dir', !favourite).catch((err: unknown) =>
              useUiStore.getState().pushNotice('Favourites not saved', String(err)),
            );
          } else setStep(id === 'file' ? 'file' : 'folder');
        }}
      />
      {step === 'file' ? (
        <NewFileDialog
          hostId={hostId}
          folder={path}
          onClose={() => setStep(null)}
          onCreated={(host, made) => onCreated(host, made, 'file')}
        />
      ) : null}
      {step === 'folder' ? (
        <NameDialog
          testID="folder-new"
          title="New folder"
          action="Create"
          initial=""
          onClose={() => setStep(null)}
          onSubmit={async (name) => {
            const made = childPath(path, name);
            await api.hostFileMkdir(hostId, made);
            onCreated(hostId, made, 'dir');
          }}
        />
      ) : null}
    </>
  );
}
