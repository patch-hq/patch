// A file's ⋯ menu: rename and delete, each asking for what it needs (spec/15 § Files).

import { api, parentOf } from '@patch/client';
import React from 'react';
import { Text } from 'react-native';
import { MoreHorizontal } from 'lucide-react-native';
import { AnchoredMenu } from '../AnchoredMenu';
import { Dialog } from '../ui/Dialog';
import { SheetActions, SheetButton } from '../ui/SheetActions';
import { SheetHeader } from '../ui/SheetHeader';
import { baseName, childPath } from '../../lib/filePaths';
import { typography, useTheme } from '../../lib/theme';
import { HeaderButton } from './FilesHeader';
import { NameDialog } from './NameDialog';

type Step = 'menu' | 'rename' | 'delete' | null;

export function FileMenu({
  hostId,
  path,
  onRenamed,
  onDeleted,
}: {
  hostId: string;
  path: string;
  onRenamed(path: string): void;
  onDeleted(): void;
}): React.ReactElement {
  const colors = useTheme();
  const [step, setStep] = React.useState<Step>(null);
  const [error, setError] = React.useState<string | null>(null);
  return (
    <>
      <HeaderButton
        testID="file-menu"
        label="More"
        icon={<MoreHorizontal size={22} color={colors.ink} />}
        onPress={() => setStep('menu')}
      />
      <AnchoredMenu
        visible={step === 'menu'}
        items={[
          { id: 'rename', label: 'Rename', testID: 'file-menu-rename' },
          { id: 'delete', label: 'Delete', destructive: true, testID: 'file-menu-delete' },
        ]}
        onSelect={(id) => setStep(id === 'rename' ? 'rename' : 'delete')}
        onDismiss={() => setStep(null)}
      />
      {step === 'rename' ? (
        <NameDialog
          testID="file-rename"
          title="Rename"
          action="Rename"
          initial={baseName(path)}
          onClose={() => setStep(null)}
          onSubmit={async (name) => {
            const to = childPath(parentOf(path), name);
            await api.hostFileRename(hostId, path, to);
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
                  .then(onDeleted, (err: unknown) =>
                    setError(err instanceof Error ? err.message : String(err)),
                  )
              }
            />
          </SheetActions>
        </Dialog>
      ) : null}
    </>
  );
}
