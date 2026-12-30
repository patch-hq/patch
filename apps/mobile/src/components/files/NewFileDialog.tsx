// The New file dialog (spec/15 § Files): a name, and the folder it goes in.

import { api, newFileErrorText } from '@patch/client';
import React from 'react';
import { Text } from 'react-native';
import { FolderButton } from '../FolderButton';
import { childPath } from '../../lib/filePaths';
import { space, typography, useTheme } from '../../lib/theme';
import { NameDialog } from './NameDialog';

export function NewFileDialog({
  hostId,
  folder,
  name = '',
  onCreated,
  onClose,
}: {
  hostId: string;
  /** Where it goes unless another is picked; empty when there is nothing to start from. */
  folder: string;
  name?: string;
  onCreated(hostId: string, path: string): void;
  onClose(): void;
}): React.ReactElement {
  const colors = useTheme();
  const [place, setPlace] = React.useState({ hostId, folder });
  return (
    <NameDialog
      testID="new-file"
      title="New file"
      action="Create"
      initial={name}
      label="Name"
      blocked={place.folder === ''}
      onClose={onClose}
      onSubmit={async (chosen) => {
        const made = childPath(place.folder, chosen);
        try {
          await api.hostFileCreate(place.hostId, made);
        } catch (err) {
          throw new Error(newFileErrorText(err, chosen));
        }
        onCreated(place.hostId, made);
      }}
    >
      <Text style={{ ...typography.meta, color: colors.ink2, marginTop: space.xs }}>Folder</Text>
      <FolderButton
        testID="new-file-folder"
        hostId={place.hostId}
        folder={place.folder}
        onPick={(nextHost, nextFolder) => setPlace({ hostId: nextHost, folder: nextFolder })}
      />
    </NameDialog>
  );
}
