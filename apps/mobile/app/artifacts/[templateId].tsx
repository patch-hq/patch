// One template (spec/14 § Artifacts — The library): its picture and what was made from it.
// Anything to do with it is done in a chat.

import React from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ArrowLeft, MessageSquare, Trash2 } from 'lucide-react-native';
import { useArtifactList, useTemplates } from '@patch/client';
import { ArtifactViewerHost, openArtifactViewer } from '../../src/components/ArtifactViewer';
import { ServedImage } from '../../src/components/chat/timeline/ServedImage';
import { NotLoaded } from '../../src/components/NotLoaded';
import { agoLabel } from '../../src/lib/agoLabel';
import { useGoBack } from '../../src/lib/goBack';
import { chatAboutTemplate, confirmDeleteTemplate } from '../../src/lib/templates';
import { radii, space, textMin, typography, useTheme } from '../../src/lib/theme';

export default function TemplateScreen(): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const goBack = useGoBack('/artifacts');
  const { templateId } = useLocalSearchParams<{ templateId: string }>();
  const { templates, view, error, retry } = useTemplates();
  const { artifacts } = useArtifactList({ templateId });
  const t = templates?.find((x) => x.templateId === templateId);
  return (
    <View testID="template-screen" style={{ flex: 1, backgroundColor: colors.paper }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
          padding: space.md,
          paddingBottom: space.sm,
        }}
      >
        <Pressable
          testID="template-back"
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={goBack}
          hitSlop={space.sm}
        >
          <ArrowLeft size={22} color={colors.ink2} />
        </Pressable>
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          style={{ ...typography.title, color: colors.ink, flex: 1 }}
        >
          {t?.name ?? 'Template'}
        </Text>
        {t ? (
          <Pressable
            testID="template-delete"
            accessibilityRole="button"
            accessibilityLabel="Delete template"
            onPress={() => confirmDeleteTemplate(t, goBack)}
            hitSlop={space.sm}
          >
            <Trash2 size={21} color={colors.ink2} />
          </Pressable>
        ) : null}
      </View>
      {t === undefined ? (
        <View style={{ padding: space.md }}>
          {templates === undefined ? (
            <NotLoaded
              view={view}
              error={view === 'failed' ? error : null}
              onRetry={() => void retry()}
            />
          ) : (
            <Text testID="template-missing" style={{ color: colors.ink3 }}>
              This template has been deleted
            </Text>
          )}
        </View>
      ) : (
        <>
          <ScrollView contentContainerStyle={{ padding: space.md, paddingTop: space.xs }}>
            <ServedImage
              url={t.thumbUrl}
              resizeMode="cover"
              accessibilityLabel={`The ${t.name} template`}
              style={{
                width: '100%',
                aspectRatio: 1.6,
                borderRadius: radii.radius,
                borderWidth: 1,
                borderColor: colors.divider,
                backgroundColor: colors.bgSoft,
              }}
            />
            {artifacts !== undefined && artifacts.length > 0 ? (
              <View testID="template-made" style={{ marginTop: space.lg }}>
                <Text
                  accessibilityRole="header"
                  style={{ ...typography.groupHeader, color: colors.ink }}
                >
                  Made from this
                </Text>
                {artifacts.map((a) => (
                  <Pressable
                    key={`${a.chatId}/${a.artifactId}`}
                    testID={`template-made-${a.artifactId}`}
                    accessibilityRole="button"
                    onPress={() =>
                      openArtifactViewer(a.url, a.title, {
                        kind: 'artifact',
                        chatId: a.chatId,
                        artifactId: a.artifactId,
                      })
                    }
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: space.md,
                      minHeight: 48,
                      borderBottomWidth: 1,
                      borderColor: colors.divider,
                    }}
                  >
                    <Text
                      numberOfLines={1}
                      style={{ ...typography.body, flex: 1, color: colors.ink }}
                    >
                      {a.title}
                    </Text>
                    <Text style={{ color: colors.ink3, fontSize: textMin }}>
                      {agoLabel(a.updatedAt)}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
          </ScrollView>
          <View style={{ padding: space.md }}>
            <Pressable
              testID="template-chat"
              accessibilityRole="button"
              onPress={() => void chatAboutTemplate(t, router)}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: space.sm,
                minHeight: 50,
                borderRadius: radii.radius,
                backgroundColor: colors.leaf,
              }}
            >
              <MessageSquare size={18} color={colors.onAccent} />
              <Text style={{ ...typography.groupHeader, color: colors.onAccent }}>
                Open in chat
              </Text>
            </Pressable>
          </View>
        </>
      )}
      <ArtifactViewerHost />
    </View>
  );
}
