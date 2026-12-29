// The prompt: Write and Preview, Insert value at the cursor, and a button that takes it up to the
// whole screen. A name the job does not have is named in red under the box, with the nearest one it
// does have.

import React from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { Braces, Maximize2 } from 'lucide-react-native';
import { insertValue, previewPrompt, unknownNames, withAction } from '@patch/client';
import { radii, space, typography, useTheme } from '../../lib/theme';
import { Seg } from '../webhooks/Seg';
import { ExpandedEditor } from './ExpandedEditor';
import { Field, Problem, SmallButton } from './fields';
import { useForm } from './formContext';
import { InsertValueSheet } from './InsertValue';

type Mode = 'write' | 'preview';

export function PromptEditor(): React.ReactElement | null {
  const colors = useTheme();
  const { draft, update, last, test, problems } = useForm();
  const { action } = draft;
  const [mode, setMode] = React.useState<Mode>('write');
  const [inserting, setInserting] = React.useState(false);
  const [expanded, setExpanded] = React.useState(false);
  const [selection, setSelection] = React.useState({ start: 0, end: 0 });
  // After an insert the cursor is put after the value; any later move of it is the person's again.
  const [forced, setForced] = React.useState<{ start: number; end: number } | null>(null);
  if (action.type === 'script') return null;
  const text = action.prompt ?? '';
  const set = (v: string): void => update((d) => withAction(d, { prompt: v || undefined }));
  const values = {
    trigger: draft.trigger,
    gate: draft.gate,
    ...(last ? { last } : {}),
    ...(test.stdout !== null ? { test: { stdout: test.stdout } } : {}),
  };
  const unknown = unknownNames(text, values).filter((u) => u.message !== problems.instructions);
  const preview = previewPrompt(text, values);
  return (
    <Field field="instructions">
      <View
        style={{
          borderWidth: 1,
          borderColor: colors.divider,
          borderRadius: radii.radius,
          backgroundColor: colors.paperRaised,
        }}
      >
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: space.sm,
            padding: space.sm,
            borderBottomWidth: 1,
            borderColor: colors.lineSoft,
          }}
        >
          <View style={{ width: 150 }}>
            <Seg<Mode>
              testID="job-prompt-mode"
              value={mode}
              options={[
                { id: 'write', label: 'Write' },
                { id: 'preview', label: 'Preview' },
              ]}
              onChange={setMode}
            />
          </View>
          <View style={{ flex: 1, alignItems: 'flex-end' }}>
            <SmallButton
              label="Insert value"
              testID="job-prompt-insert"
              onPress={() => setInserting(true)}
              icon={<Braces size={14} color={colors.ink} />}
            />
          </View>
          <Pressable
            onPress={() => setExpanded(true)}
            testID="job-prompt-expand"
            accessibilityLabel="Expand prompt"
            style={{ padding: space.xs }}
          >
            <Maximize2 size={18} color={colors.ink2} />
          </Pressable>
        </View>
        {mode === 'write' ? (
          <TextInput
            value={text}
            onChangeText={set}
            multiline
            testID="job-prompt"
            placeholder="What should the agent do?"
            placeholderTextColor={colors.inkFaint}
            selection={forced ?? undefined}
            onSelectionChange={(e) => {
              setSelection(e.nativeEvent.selection);
              setForced(null);
            }}
            style={{
              ...typography.body,
              color: colors.ink,
              minHeight: 220,
              padding: space.lg,
              textAlignVertical: 'top',
            }}
          />
        ) : (
          <Text
            testID="job-prompt-preview"
            style={{ ...typography.body, color: colors.ink, minHeight: 220, padding: space.lg }}
          >
            {preview ?? text}
          </Text>
        )}
      </View>
      {unknown.map((u) => (
        <Problem key={u.name}>{u.message}</Problem>
      ))}
      {inserting ? (
        <InsertValueSheet
          onClose={() => setInserting(false)}
          onPick={(item, skip) => {
            const edit = insertValue(text, selection, item, skip);
            set(edit.text);
            setForced({ start: edit.cursor, end: edit.cursor });
            setInserting(false);
          }}
        />
      ) : null}
      <ExpandedEditor
        visible={expanded}
        title="Prompt"
        value={text}
        onChange={set}
        onClose={() => setExpanded(false)}
        selection={forced}
        onSelection={(s) => {
          setSelection(s);
          setForced(null);
        }}
        actions={
          <SmallButton
            label="Insert value"
            testID="job-prompt-expanded-insert"
            onPress={() => setInserting(true)}
            icon={<Braces size={14} color={colors.ink} />}
          />
        }
        testID="job-prompt-expanded"
      />
    </Field>
  );
}
