// Host file editor (spec/15 § Host files and terminal, spec/03 § Host files).
//
// Open one text file on a host, edit it, and Save — explicitly: nothing is
// written until Save is pressed, and a dot beside the name says there are
// unsaved changes. Monospace, with no autocorrect or capitalisation, because
// what gets edited here is code, config and skills.
//
// A save goes over the version the file was OPENED at. If it changed on disk
// since (the agent edited it, another surface saved it), the host refuses the
// save and the editor says so, offering to reload the file — it never writes
// over someone else's change. Leaving with unsaved changes asks first.

import { usePresenceStore, hostNameOf } from '@patch/client';
import React from 'react';
import { BackHandler, Pressable, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { folderName } from '@patch/wire';
import { api } from '../../../src/api/rest';
import { HostToolHeader } from '../../../src/components/HostToolHeader';
import { isHostOffline, isSaveConflict } from '../../../src/lib/hostFiles';
import { useGoBack } from '../../../src/lib/goBack';
import { fonts, radii, space, textMin, useTheme } from '../../../src/lib/theme';
import { confirmDestructive, reportFailure } from '../../../src/lib/dialogs';
import { Spinner } from '../../../src/components/ui/Spinner';

interface Loaded {
  /** What is on disk as of the last read or save. */
  saved: string;
  version: string;
}

export default function HostFileEditor(): React.ReactElement {
  const colors = useTheme();
  const { hostId, path } = useLocalSearchParams<{ hostId: string; path: string }>();
  const goBack = useGoBack(`/settings/hosts?hostId=${hostId}`);
  const hostName = usePresenceStore((s) => hostNameOf(s.hosts[hostId], hostId));

  const [loaded, setLoaded] = React.useState<Loaded | null>(null);
  const [text, setText] = React.useState('');
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [offline, setOffline] = React.useState(false);
  const [saving, setSaving] = React.useState(false);

  const load = React.useCallback(async (): Promise<void> => {
    setLoadError(null);
    setOffline(false);
    try {
      const res = await api.hostFileRead(hostId, path);
      setLoaded({ saved: res.content, version: res.version });
      setText(res.content);
    } catch (e) {
      if (isHostOffline(e)) setOffline(true);
      else setLoadError((e as Error).message);
    }
  }, [hostId, path]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const dirty = loaded !== null && text !== loaded.saved;

  const save = async (): Promise<void> => {
    if (loaded === null || !dirty || saving) return;
    setSaving(true);
    const content = text;
    try {
      const res = await api.hostFileWrite(hostId, {
        path,
        content,
        baseVersion: loaded.version,
      });
      setLoaded({ saved: content, version: res.version });
    } catch (e) {
      if (isHostOffline(e)) {
        setOffline(true);
      } else if (isSaveConflict(e)) {
        confirmDestructive({
          title: 'Changed on disk',
          message: 'This file changed since you opened it, so your save was not written.',
          cancel: 'Keep editing',
          action: 'Reload',
          onConfirm: () => void load(),
        });
      } else {
        reportFailure('save', e);
      }
    } finally {
      setSaving(false);
    }
  };

  // Back — the header's and the system's — asks before dropping edits.
  const leave = React.useCallback((): boolean => {
    if (!dirty) {
      goBack();
      return true;
    }
    confirmDestructive({
      title: 'Discard changes?',
      message: 'Your edits to this file have not been saved.',
      cancel: 'Keep editing',
      action: 'Discard',
      onConfirm: goBack,
    });
    return true;
  }, [dirty, goBack]);

  React.useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', leave);
    return () => sub.remove();
  }, [leave]);

  const name = folderName(path);

  return (
    <View style={{ flex: 1, backgroundColor: colors.paper }}>
      <HostToolHeader
        title={dirty ? `${name} ●` : name}
        hostName={`${hostName} · ${path}`}
        onBack={() => void leave()}
        right={
          <Pressable
            testID="editor-save"
            accessibilityRole="button"
            accessibilityLabel="Save"
            accessibilityState={{ disabled: !dirty || saving }}
            disabled={!dirty || saving}
            onPress={() => void save()}
            style={{
              paddingHorizontal: space.md,
              paddingVertical: space.xs,
              marginRight: space.xs,
              borderRadius: radii.radius,
              backgroundColor: dirty ? colors.leaf : colors.paperRaised,
              opacity: saving ? 0.6 : 1,
            }}
          >
            <Text
              style={{ color: dirty ? colors.onAccent : colors.ink3, fontFamily: fonts.bodyBold }}
            >
              {saving ? 'Saving…' : 'Save'}
            </Text>
          </Pressable>
        }
      />
      {offline ? (
        <Text
          testID="editor-offline"
          style={{ color: colors.ink3, paddingHorizontal: space.lg, paddingVertical: space.md }}
        >
          Host offline
        </Text>
      ) : loadError !== null ? (
        <Text
          testID="editor-error"
          style={{ color: colors.red, paddingHorizontal: space.lg, paddingVertical: space.md }}
        >
          {loadError}
        </Text>
      ) : loaded === null ? (
        <Spinner
          testID="editor-loading"
          color={colors.leaf}
          style={{ margin: space.xl }}
          size={24}
        />
      ) : (
        <TextInput
          testID="editor-text"
          value={text}
          onChangeText={setText}
          multiline
          autoCorrect={false}
          autoCapitalize="none"
          spellCheck={false}
          autoComplete="off"
          textAlignVertical="top"
          scrollEnabled
          style={{
            flex: 1,
            color: colors.ink,
            fontFamily: fonts.mono,
            fontSize: textMin,
            paddingHorizontal: space.md,
            paddingVertical: space.sm,
          }}
        />
      )}
    </View>
  );
}
