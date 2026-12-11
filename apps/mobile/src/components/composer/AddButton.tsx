import React from 'react';
import { Pressable } from 'react-native';
import { Plus } from 'lucide-react-native';
import { useTheme } from '../../lib/theme';
import { AnchoredMenu } from '../AnchoredMenu';
import {
  FIELD_BUTTON_INSET,
  FIELD_BUTTON_SIZE,
  FIELD_CONTROL_HIT_SLOP,
  ICON_SIZE,
  ICON_STROKE,
} from './metrics';
import type { Attachments } from './useAttachments';
import type { SlashMenu } from './useSlashMenu';

/** The + in the field's bottom-left corner: what goes into the message. Usable mid-dictation. */
export function AddButton({
  att,
  slash,
  disabled,
  disabledReason,
  resolving,
}: {
  att: Attachments;
  slash: SlashMenu;
  disabled: boolean;
  disabledReason: string | null;
  resolving: boolean;
}): React.ReactElement {
  const colors = useTheme();
  const [menuOpen, setMenuOpen] = React.useState(false);
  return (
    <>
      <Pressable
        testID="composer-add"
        onPress={() => setMenuOpen(true)}
        disabled={disabled || resolving}
        hitSlop={FIELD_CONTROL_HIT_SLOP}
        style={({ pressed }) => ({
          position: 'absolute',
          left: FIELD_BUTTON_INSET,
          bottom: FIELD_BUTTON_INSET,
          width: FIELD_BUTTON_SIZE,
          height: FIELD_BUTTON_SIZE,
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: FIELD_BUTTON_SIZE / 2,
          backgroundColor: pressed ? colors.divider : 'transparent',
        })}
        accessibilityRole="button"
        accessibilityLabel={
          disabled ? `Attach unavailable — ${disabledReason ?? 'disconnected'}` : 'Add to message'
        }
      >
        <Plus
          size={ICON_SIZE}
          strokeWidth={ICON_STROKE}
          color={disabled ? colors.inkFaint : colors.ink3}
        />
      </Pressable>
      <AnchoredMenu
        visible={menuOpen}
        items={[
          { id: 'skill', label: 'Skill', testID: 'add-menu-skill' },
          { id: 'camera', label: 'Take photo', testID: 'add-menu-camera' },
          { id: 'image', label: 'Photo or image', testID: 'add-menu-image' },
          { id: 'file', label: 'Any file', testID: 'add-menu-file' },
          { id: 'sketch', label: 'Sketch', testID: 'add-menu-sketch' },
        ]}
        onSelect={(id) => {
          setMenuOpen(false);
          // A menu left open across the host going away must not act on it.
          if (disabled || resolving) return;
          if (id === 'skill') slash.start();
          else if (id === 'camera') void att.takePhoto();
          else if (id === 'image') void att.pickImage();
          else if (id === 'file') void att.pickDocument();
          else if (id === 'sketch') att.setSketching(true);
        }}
        onDismiss={() => setMenuOpen(false)}
        placement="bottom"
        nonModal
      />
    </>
  );
}
