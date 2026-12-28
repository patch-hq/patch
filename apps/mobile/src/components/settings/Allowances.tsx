import React from 'react';
import { useAllowances } from '@patch/client';
import { SettingsSection } from '../SettingsSection';
import { Row } from '../ui/Row';
import { ErrorLine, SettingsButton } from './ui';

/** What the person always allowed, chat by chat. Not there at all while nothing is. */
export function Allowances(): React.ReactElement | null {
  const { rows, error, remove } = useAllowances();
  if (error === null && rows.length === 0) return null;
  return (
    <SettingsSection title="Always allowed" testID="sensitive-allowances">
      {error ? <ErrorLine message={error.message} testID="sensitive-allowances-error" /> : null}
      {rows.map((r) => (
        <Row
          key={`${r.chatId}/${r.area}`}
          testID="allowance-row"
          title={r.chat}
          subtitle={r.label}
          right={
            <SettingsButton
              label="Remove"
              variant="danger"
              accessibilityLabel={`Remove ${r.label} from ${r.chat}`}
              testID={`allowance-remove-${r.chatId}-${r.area}`}
              onPress={() => void remove(r)}
            />
          }
        />
      ))}
    </SettingsSection>
  );
}
