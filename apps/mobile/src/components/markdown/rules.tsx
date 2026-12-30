// How each markdown node of a message is drawn, where the library's own rule does not do.

import React from 'react';
import { ScrollView, StyleSheet, Text, View, type TextStyle } from 'react-native';
import { ExternalLink } from 'lucide-react-native';
import { type ASTNode, type RenderRules } from 'react-native-markdown-display';
import { useRouter } from 'expo-router';
import { chatLinkRoute, routeLink } from '../../lib/linkRouter';
import { openLink } from '../../lib/openLink';
import { ChatHostContext, fileLinkTarget } from '../../lib/fileLink';
import { useOpenFile, type FileAt } from '../../lib/workspace';
import { copyMessageText } from '../MessageActions';
import { filePathOfHref, SKILL_HREF_PREFIX } from '@patch/client';
import { FileChip } from '../FileChip';
import { SkillChip } from '../SkillChip';
import { space } from '../../lib/theme';

// A link to another chat opens it inside the app (spec/14 § Message links).
function ChatLinkText({
  route,
  style,
  children,
}: {
  route: string;
  style: unknown;
  children: React.ReactNode;
}): React.ReactElement {
  const router = useRouter();
  return (
    <Text style={style as never} onPress={() => router.push(route as never)}>
      {children}
    </Text>
  );
}

// A link to a file on the chat's host opens it in Files, at the line the link names.
function FileLinkText({
  path,
  at,
  style,
  children,
}: {
  path: string;
  at: FileAt;
  style: unknown;
  children: React.ReactNode;
}): React.ReactElement {
  const openFile = useOpenFile();
  const hostId = React.useContext(ChatHostContext);
  return (
    <Text
      style={style as never}
      onPress={hostId === null ? undefined : () => openFile(hostId, path, at)}
    >
      {children}
    </Text>
  );
}

// The library's default `text`/`code_inline`/`code_block`/`fence` rules render
// a plain `<Text>` with no way to set RN's `selectable` (a component prop, not
// a style), so those four leaf rules are overridden here to carry it. Trims a
// trailing parser newline off code blocks/fences, matching the library's own
// default rule.
//
// The chat transcript renders with `selectable={false}` (spec/15 § Chat
// detail — Copying message text): a selectable leaf swallows the long-press
// that opens Copy text / Select text, and Android selection can't cross from
// one leaf to the next anyway, so partial selection lives in the full-screen
// select view (components/MessageActions.tsx), not in the bubble.
function trimTrailingNewline(content: string): string {
  return content.endsWith('\n') ? content.slice(0, -1) : content;
}
const tableScroll = { marginBottom: space.sm };
const tableScrollContent = { flexGrow: 1 };
// Narrowest a column may get before the table scrolls instead.
export const TABLE_CELL_MIN_WIDTH = 104;

// A table is held to the width of the message so its cells wrap; only one with
// more columns than fit at TABLE_CELL_MIN_WIDTH each scrolls sideways. A fenced
// block passes no column count and always scrolls at its natural width.
//
// One that scrolls takes the touch the moment a finger lands on it. Otherwise
// the message's long-press Pressable becomes the JS responder, and on Android
// the responder's view intercepts every move from its children, so the
// scroller inside it never sees a drag that starts slowly.
function TableScroll({
  children,
  columns,
}: {
  children: React.ReactNode;
  columns?: number;
}): React.ReactElement {
  const [width, setWidth] = React.useState(0);
  const [contentWidth, setContentWidth] = React.useState(0);
  const scrolls = contentWidth > width + 1;
  const contentStyle =
    columns !== undefined
      ? { width: Math.max(width, columns * TABLE_CELL_MIN_WIDTH) }
      : tableScrollContent;
  return (
    <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator
        nestedScrollEnabled
        contentContainerStyle={contentStyle}
        style={tableScroll}
        onContentSizeChange={(w) => setContentWidth(w)}
      >
        <View style={tableScrollContent} onStartShouldSetResponder={() => scrolls}>
          {children}
        </View>
      </ScrollView>
    </View>
  );
}
type AstNode = { children?: AstNode[] };
function tableColumns(node: AstNode): number {
  const firstRow = node.children?.[0]?.children?.[0];
  return Math.max(1, firstRow?.children?.length ?? 1);
}
export function leafRules(selectable: boolean): RenderRules {
  return {
    // A wide table scrolls sideways rather than squashing its columns into the
    // screen's width (spec/15 § Chat detail — Wide tables). `flexGrow` on both
    // the scroller's content and the table lets a narrow one still fill the row.
    table: (node, children, _parent, styles) => (
      <TableScroll key={node.key} columns={tableColumns(node)}>
        <View style={styles._VIEW_SAFE_table}>{children}</View>
      </TableScroll>
    ),
    // Every other BODY row takes the stripe fill (spec/14 § Theming → Tables);
    // `node.index` is the row's position among its siblings, and the header
    // row is already set apart by its own fill.
    tr: (node, children, parent, styles) => (
      <View
        key={node.key}
        style={[
          styles._VIEW_SAFE_tr,
          parent[0]?.type === 'tbody' && node.index % 2 === 1 ? styles._VIEW_SAFE_tr_stripe : null,
        ]}
      >
        {children}
      </View>
    ),
    // A link that opens the browser ends in an icon that says so, inside the
    // same tap target (spec/14 § Message links).
    link: (node: ASTNode, children, _parent, styles) => {
      const href = String(node.attributes['href']);
      // A skill named in a sent message (spec/15 § Skill chips in sent messages).
      if (href.startsWith(SKILL_HREF_PREFIX))
        return <SkillChip key={node.key} name={href.slice(SKILL_HREF_PREFIX.length)} />;
      const named = filePathOfHref(href);
      if (named !== null) return <FileChip key={node.key} path={named} />;
      const chatRoute = chatLinkRoute(href);
      if (chatRoute) {
        return (
          <ChatLinkText key={node.key} route={chatRoute} style={styles['link']}>
            {children}
          </ChatLinkText>
        );
      }
      const file = fileLinkTarget(href);
      if (file) {
        return (
          <FileLinkText key={node.key} path={file.path} at={file.at} style={styles['link']}>
            {children}
          </FileLinkText>
        );
      }
      return (
        <Text
          key={node.key}
          style={styles['link']}
          onPress={() => openLink(href)}
          onLongPress={() => void copyMessageText(href)}
        >
          {children}
          {routeLink(href).kind === 'browser' ? (
            // Inside a line of Text only a View's own box is laid out: a margin is ignored.
            <View style={{ paddingLeft: 2, transform: [{ translateY: 1 }] }}>
              <ExternalLink
                testID="link-external"
                size={13}
                color={StyleSheet.flatten<TextStyle>(styles['link'])?.color}
              />
            </View>
          ) : null}
        </Text>
      );
    },
    text: (node: ASTNode, _children, _parent, styles, inheritedStyles = {}) => (
      <Text key={node.key} selectable={selectable} style={[inheritedStyles, styles.text]}>
        {node.content}
      </Text>
    ),
    code_inline: (node: ASTNode, _children, _parent, styles, inheritedStyles = {}) => (
      <Text key={node.key} selectable={selectable} style={[inheritedStyles, styles.code_inline]}>
        {node.content}
      </Text>
    ),
    code_block: (node: ASTNode, _children, _parent, styles, inheritedStyles = {}) => (
      <Text key={node.key} selectable={selectable} style={[inheritedStyles, styles.code_block]}>
        {trimTrailingNewline(node.content)}
      </Text>
    ),
    // A fenced block never wraps: long lines (a box-drawn table, a command)
    // scroll sideways, as a table does.
    fence: (node: ASTNode, _children, _parent, styles, inheritedStyles = {}) => (
      <TableScroll key={node.key}>
        <Text selectable={selectable} style={[inheritedStyles, styles.fence]}>
          {trimTrailingNewline(node.content)}
        </Text>
      </TableScroll>
    ),
  };
}
