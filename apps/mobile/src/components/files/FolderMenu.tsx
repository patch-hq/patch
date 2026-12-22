// A folder's ⋯ menu: new file, new folder, and keeping it in Favourites (spec/15 § Files).

import { api, setFavourite, useFavourites } from '@patch/client';
import React from 'react';
import { MoreHorizontal } from 'lucide-react-native';
import { AnchoredMenu } from '../AnchoredMenu';
import { childPath } from '../../lib/filePaths';
import { useTheme } from '../../lib/theme';
import { useUiStore } from '../../stores/uiStore';
import { HeaderButton } from './FilesHeader';
import { NameDialog } from './NameDialog';

type Step = 'menu' | 'file' | 'folder' | null;

export function FolderMenu({
  hostId,
  path,
  onCreated,
}: {
  hostId: string;
  path: string;
  onCreated(path: string, kind: 'file' | 'dir'): void;
}): React.ReactElement {
  const colors = useTheme();
  const [step, setStep] = React.useState<Step>(null);
  const favourite = useFavourites(hostId, 'dir').includes(path);
  return (
    <>
      <HeaderButton
        testID="folder-menu"
        label="More"
        icon={<MoreHorizontal size={22} color={colors.ink} />}
        onPress={() => setStep('menu')}
      />
      <AnchoredMenu
        visible={step === 'menu'}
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
            setStep(null);
            setFavourite(hostId, path, 'dir', !favourite).catch((err: unknown) =>
              useUiStore.getState().pushNotice('Favourites not saved', String(err)),
            );
          } else setStep(id === 'file' ? 'file' : 'folder');
        }}
        onDismiss={() => setStep(null)}
      />
      {step === 'file' || step === 'folder' ? (
        <NameDialog
          testID="folder-new"
          title={step === 'file' ? 'New file' : 'New folder'}
          action="Create"
          initial=""
          onClose={() => setStep(null)}
          onSubmit={async (name) => {
            const made = childPath(path, name);
            if (step === 'file') await api.hostFileCreate(hostId, made);
            else await api.hostFileMkdir(hostId, made);
            onCreated(made, step === 'file' ? 'file' : 'dir');
          }}
        />
      ) : null}
    </>
  );
}
