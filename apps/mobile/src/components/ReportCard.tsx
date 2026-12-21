// A report (spec/15 § Inbox, Reports and Triage): what an agent handed the user
// with `patch_report`. The chat it came from and when, the title, the body as
// markdown, then Done and Open chat →. A done report has no Done.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { ArrowRight, Check } from 'lucide-react-native';
import type { ReportView } from '@patch/wire';
import { ChatMarkdown } from './ChatMarkdown';
import { agoLabel } from '../lib/agoLabel';
import { fonts, radii, space, textMin, useTheme } from '../lib/theme';

export function ReportCard({
  report,
  chatName,
  onDone,
  onOpenChat,
  busy = false,
  error = null,
}: {
  report: ReportView;
  chatName: string;
  /** Absent for a done report. */
  onDone?: () => void;
  onOpenChat: () => void;
  busy?: boolean;
  error?: string | null;
}): React.ReactElement {
  const colors = useTheme();
  const button = {
    flex: 1,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: space.xs,
    minHeight: 44,
    borderRadius: radii.radius,
    borderWidth: 1,
    borderColor: colors.divider,
  };
  const buttonText = { color: colors.ink, fontFamily: fonts.bodyMedium, fontSize: 15 };
  return (
    <View
      testID={`report-${report.id}`}
      style={{
        backgroundColor: colors.paperRaised,
        borderWidth: 1,
        borderColor: colors.divider,
        borderRadius: radii.lg + 2,
        paddingHorizontal: space.lg,
        paddingVertical: space.md,
      }}
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space.sm }}>
        <Text
          testID="report-from"
          numberOfLines={1}
          style={{ flex: 1, color: colors.ink2, fontFamily: fonts.bodyBold, fontSize: textMin }}
        >
          {chatName}
        </Text>
        <Text testID="report-when" style={{ color: colors.ink3, fontSize: textMin }}>
          {agoLabel(report.createdAt)}
        </Text>
      </View>
      <Text
        testID="report-title"
        style={{
          marginTop: space.xs,
          color: colors.ink,
          fontFamily: fonts.bodyBold,
          fontSize: 17,
          lineHeight: 23,
        }}
      >
        {report.title}
      </Text>
      <View testID="report-body">
        <ChatMarkdown content={report.body} color={colors.ink} />
      </View>
      {error !== null ? (
        <Text testID="report-error" style={{ color: colors.red, fontSize: textMin }}>
          {error}
        </Text>
      ) : null}
      <View style={{ flexDirection: 'row', gap: space.sm, marginTop: space.sm }}>
        {onDone ? (
          <Pressable
            testID="report-done"
            accessibilityRole="button"
            accessibilityLabel="Done"
            disabled={busy}
            onPress={onDone}
            style={{ ...button, opacity: busy ? 0.5 : 1 }}
          >
            <Check size={16} color={colors.ink} />
            <Text style={buttonText}>Done</Text>
          </Pressable>
        ) : null}
        <Pressable
          testID="report-open-chat"
          accessibilityRole="button"
          accessibilityLabel="Open chat"
          onPress={onOpenChat}
          style={button}
        >
          <Text style={buttonText}>Open chat</Text>
          <ArrowRight size={16} color={colors.ink} />
        </Pressable>
      </View>
    </View>
  );
}
