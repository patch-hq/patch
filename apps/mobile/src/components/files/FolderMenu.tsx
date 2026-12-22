// A folder's ⋯ menu: new file, new folder, and keeping it in Places (spec/15 § Files).

import { api, setPinned, usePins } from '@patch/client';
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
  const pinned = usePins(hostId).includes(path);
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
            id: 'pin',
            label: pinned ? 'Remove from places' : 'Add to places',
            testID: 'folder-menu-pin',
          },
        ]}
        onSelect={(id) => {
          if (id === 'pin') {
            setStep(null);
            setPinned(hostId, path, !pinned).catch((err: unknown) =>
              useUiStore.getState().pushNotice('Places not saved', String(err)),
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
