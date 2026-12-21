// Where dictation's words come from (spec/07 § Dictation engines): this device's engine, tidy-up
// where the engine has one, the other devices, and the ones no longer in use.

import { useAccountKeys, type SettingsResponse } from '@patch/client';
import React from 'react';
import { Modal, Pressable, Text, useWindowDimensions, View, type ViewInstance } from 'react-native';
import { AudioLines } from 'lucide-react-native';
import { pickerIds, pickerLabels, pickerProviders } from '@patch/wire/providerPickers';
import { SpeechToTextEngine } from '@patch/wire/audio';
import {
  speechToTextLabel,
  backendSetupLine,
  dictationIsLive,
  tidyApplies,
  type AudioSurfaceKind,
  DictationEngineSchema,
  type DictationEngine,
} from '@patch/wire/audio';
import type { Open } from '@patch/wire';
import { radii, space, typography, useTheme } from '../../lib/theme';
import { Row } from '../ui/Row';
import { saveSettings } from '@patch/client';
import { SetupLine } from './SetupLine';
import { Chips, Disclosure, WithSettings } from './ui';

const DICTATION_LABELS = pickerLabels<DictationEngine>(pickerProviders('dictation'));

const LIVE_HINT = 'Live: words appear as you speak';

/**
 * The Live mark on each engine that transcribes word by word as you speak: an
 * icon, whose words open in a small popover above it when it is tapped.
 */
function LiveMark(): React.ReactElement {
  const colors = useTheme();
  const { width, height } = useWindowDimensions();
  const ref = React.useRef<ViewInstance>(null);
  const [at, setAt] = React.useState<{ x: number; y: number } | null>(null);
  const bubble = 240;
  return (
    <>
      <Pressable
        ref={ref}
        testID="dictation-live-chip"
        accessibilityRole="button"
        accessibilityLabel={LIVE_HINT}
        hitSlop={6}
        onPress={() => ref.current?.measureInWindow((x, y, w) => setAt({ x: x + w / 2, y }))}
      >
        <AudioLines size={14} color={colors.red} />
      </Pressable>
      <Modal
        transparent
        statusBarTranslucent
        animationType="fade"
        visible={at !== null}
        onRequestClose={() => setAt(null)}
      >
        <Pressable
          testID="dictation-live-popover-backdrop"
          style={{ flex: 1 }}
          onPress={() => setAt(null)}
        >
          {at !== null ? (
            <View
              testID="dictation-live-popover"
              style={{
                position: 'absolute',
                left: Math.min(Math.max(space.md, at.x - bubble / 2), width - bubble - space.md),
                bottom: height - at.y + space.xs,
                width: bubble,
                alignItems: 'center',
              }}
            >
              <Text
                style={{
                  ...typography.meta,
                  color: colors.paperRaised,
                  backgroundColor: colors.ink,
                  borderRadius: radii.md,
                  overflow: 'hidden',
                  paddingHorizontal: space.sm,
                  paddingVertical: space.xs,
                }}
              >
                {LIVE_HINT}
              </Text>
            </View>
          ) : null}
        </Pressable>
      </Modal>
    </>
  );
}

/** Devices that dictate: phones, desktop apps and browsers. */
const DICTATING_KINDS = new Set(['mobile', 'desktop', 'web']);

type Device = SettingsResponse['devices'][number];

function dictationOf(data: SettingsResponse): {
  here: Device | undefined;
  others: Device[];
  engineOf: (d: Device) => Open<DictationEngine>;
} {
  const { dictation } = data.preferences.voiceConfig;
  const own = data.preferences.deviceDictation ?? {};
  const dictating = data.devices.filter((d) => DICTATING_KINDS.has(d.surfaceKind));
  return {
    here: dictating.find((d) => d.isCurrent),
    others: dictating.filter((d) => !d.isCurrent),
    engineOf: (d) =>
      own[d.surfaceId] ?? (d.surfaceKind === 'mobile' ? dictation.phone : dictation.computer),
  };
}

export function DictationEngines(): React.ReactElement {
  const [busy, setBusy] = React.useState(false);
  const accountKeys = useAccountKeys();
  return (
    <WithSettings testID="voice-dictation-engines">
      {(data) => {
        const own = data.preferences.deviceDictation ?? {};
        const { here, others, engineOf } = dictationOf(data);
        const engineRow = (d: Device, title: string): React.ReactElement => {
          const engine = engineOf(d);
          const status = accountKeys === null ? null : backendSetupLine(engine, accountKeys);
          return (
            <Row
              key={d.surfaceId}
              title={title}
              testID={`dictation-device-${d.surfaceId}`}
              subtitle={
                status ? (
                  <SetupLine text={status} testID={`dictation-${d.surfaceId}-keys`} />
                ) : undefined
              }
              stack
            >
              <Chips
                options={pickerIds<DictationEngine>(
                  pickerProviders('dictation', { surfaceKind: d.surfaceKind as AudioSurfaceKind }),
                )}
                // Chosen on a newer build, it can be an engine this one does not list: nothing is selected, and the row's setup line says to update.
                selected={DictationEngineSchema.isKnown(engine) ? engine : undefined}
                labelOf={(e) => DICTATION_LABELS[e]}
                badgeOf={(e) => (dictationIsLive(e) ? <LiveMark /> : null)}
                disabled={busy}
                testIDPrefix={`dictation-device-${d.surfaceId}`}
                labelPrefix={`${d.label} dictation`}
                onSelect={(next) => {
                  setBusy(true);
                  void saveSettings('Dictation', {
                    deviceDictation: { ...own, [d.surfaceId]: next },
                  }).finally(() => setBusy(false));
                }}
              />
            </Row>
          );
        };
        return (
          <>
            {here !== undefined ? engineRow(here, 'This device') : null}
            {others.length > 0 ? (
              <Disclosure
                title="Other devices"
                summary={`${others.length}`}
                testID="dictation-others"
              >
                {others.map((d) => engineRow(d, d.label))}
              </Disclosure>
            ) : null}
          </>
        );
      }}
    </WithSettings>
  );
}

/** Tidying each dictated phrase with a speech-to-text engine, where the device's engine has it. */
export function DictationTidy(): React.ReactElement {
  const [busy, setBusy] = React.useState(false);
  return (
    <WithSettings testID="voice-dictation-tidy">
      {(data) => {
        const { voiceConfig } = data.preferences;
        const { dictation } = voiceConfig;
        const { here, engineOf } = dictationOf(data);
        if (here === undefined || !tidyApplies(engineOf(here))) return <></>;
        const options = ['off', ...SpeechToTextEngine.options] as const;
        return (
          <Row title="Tidy up each phrase with" testID="dictation-tidy-row" stack>
            <Chips
              options={options}
              selected={dictation.tidy ? voiceConfig.speechToText : 'off'}
              labelOf={(e) => (e === 'off' ? 'Off' : speechToTextLabel(e))}
              disabled={busy}
              testIDPrefix="dictation-tidy"
              labelPrefix="Tidy up each phrase with"
              onSelect={(next) => {
                setBusy(true);
                // One speech-to-text setting: choosing an engine here sets it for calls and notes too.
                const config =
                  next === 'off'
                    ? { ...voiceConfig, dictation: { ...dictation, tidy: false } }
                    : {
                        ...voiceConfig,
                        speechToText: next,
                        dictation: { ...dictation, tidy: true },
                      };
                void saveSettings('Dictation tidy-up', { voiceConfig: config }).finally(() =>
                  setBusy(false),
                );
              }}
            />
          </Row>
        );
      }}
    </WithSettings>
  );
}
