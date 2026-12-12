// ToolsList — the per-chat tool inventory (patch/todo.md — "Show the tools in
// the chat so the user can see what tools the agent is calling, what each does,
// and its definition. Allow the user to turn them on and off."). Mobile's
// equivalent of desktop's ToolsPanel (packages/web/src/components/ToolsPanel.tsx),
// rendered as the body of the full-screen Tools page
// (app/chats/[chatId]/tools.tsx), reached from the chat's ⋯ menu → Tools.
//
// Lists every tool the agent can reach for — native Claude Code tools then
// Patch's own cross-chat tools — each with WHAT IT DOES, its parameter
// DEFINITION, and an on/off switch. The OFF set is per-chat (toolsStore),
// persisted, and rides `chat.input` so the host drops disabled tools from
// the model's context (Composer.tsx).

import React from 'react';
import { ScrollView, Switch, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { agentToolGroupOf, PROMPT_CATALOGUE } from '@patch/wire';
import { TOOL_CATALOG, type ToolCategory } from '../lib/toolsCatalog';
import { useToolsStore } from '../stores/toolsStore';
import { useSettingsStore } from '../stores/settingsStore';
import { promptHref } from './settings/PromptLink';
import { SettingsButton } from './settings/ui';
import { space, textMin, typography, useTheme } from '../lib/theme';

const CATEGORY_LABEL: Record<ToolCategory, string> = {
  native: 'Built-in tools',
  patch: 'Patch tools',
};

const CATEGORIES: ToolCategory[] = ['native', 'patch'];

/**
 * The description the model reads for one Patch tool lives in Settings → Prompts, with its
 * parameters: this links to it, and says when it has been edited.
 */
function ToolPromptLink({ tool }: { tool: string }): React.ReactElement | null {
  const colors = useTheme();
  const router = useRouter();
  const id = `tool.${tool}`;
  const edited = useSettingsStore((s) => s.data?.preferences.promptOverrides[id] !== undefined);
  // Not every tool is Patch's: a built-in tool has no prompt of Patch's to edit.
  if (!PROMPT_CATALOGUE.has(id)) return null;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md, marginTop: 2 }}>
      <SettingsButton
        testID={`tool-prompt-edit-${tool}`}
        label="Edit in Prompts"
        variant="quiet"
        onPress={() => router.push(promptHref(id))}
      />
      {edited && (
        <Text
          testID={`tool-prompt-edited-${tool}`}
          style={{ color: colors.ink3, fontSize: textMin }}
        >
          Edited
        </Text>
      )}
    </View>
  );
}

export function ToolsList({ chatId }: { chatId: string }): React.ReactElement {
  const colors = useTheme();
  const disabledByChat = useToolsStore((s) => s.disabledByChat);
  const toggle = useToolsStore((s) => s.toggle);
  const disabled = disabledByChat[chatId] ?? [];
  // Groups of Patch's tools switched off for every chat (Settings → Tools).
  const groupsOff = useSettingsStore((s) => s.data?.preferences.agentToolGroupsOff);

  return (
    <ScrollView testID="tools-scroll" contentContainerStyle={{ paddingBottom: space.lg }}>
      {CATEGORIES.map((cat) => (
        <View key={cat} testID={`tools-group-${cat}`} style={{ paddingBottom: space.sm }}>
          <Text
            style={{
              ...typography.sectionHeader,
              color: colors.ink3,
              paddingHorizontal: space.lg,
              paddingTop: space.md,
              paddingBottom: space.xs,
            }}
          >
            {CATEGORY_LABEL[cat]}
          </Text>
          {TOOL_CATALOG.filter((t) => t.category === cat).map((t) => {
            const group = agentToolGroupOf(t.name);
            const groupOff = group !== undefined && groupsOff?.includes(group) === true;
            const isOff = groupOff || disabled.includes(t.name);
            return (
              <View
                key={t.name}
                testID={`tool-row-${t.label}`}
                style={{
                  flexDirection: 'row',
                  alignItems: 'flex-start',
                  paddingHorizontal: space.lg,
                  paddingVertical: space.sm,
                  gap: space.md,
                }}
              >
                <View style={{ flex: 1 }}>
                  <Text style={{ ...typography.rowTitle, color: colors.ink }}>{t.label}</Text>
                  <Text style={{ color: colors.ink2, fontSize: textMin, marginTop: 2 }}>
                    {t.description}
                  </Text>
                  <Text
                    testID={`tool-def-${t.label}`}
                    style={{
                      ...typography.code,
                      color: colors.ink3,
                      marginTop: 2,
                    }}
                  >
                    {t.label}({t.params})
                  </Text>
                  {cat === 'patch' && <ToolPromptLink tool={t.label} />}
                </View>
                <Switch
                  testID={`tool-toggle-${t.label}`}
                  value={!isOff}
                  disabled={groupOff}
                  accessibilityHint={
                    groupOff ? 'Off for every chat, in Settings → Tools' : undefined
                  }
                  onValueChange={() => toggle(chatId, t.name)}
                />
              </View>
            );
          })}
        </View>
      ))}
    </ScrollView>
  );
}
