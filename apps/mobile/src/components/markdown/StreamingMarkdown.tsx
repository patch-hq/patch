import React from 'react';
import { View } from 'react-native';
import { MarkdownIt } from 'react-native-markdown-display';
import { blocksOnly } from '../../lib/markdownIt';
import { openBlockStart } from '../../lib/openBlock';
import { renderMarkdown, type MarkdownVariant } from './render';

/** The blocks nothing appended can change, as drawn, and the text they cover. */
interface Closed {
  text: string;
  blocks: React.ReactElement[];
}
const NOTHING: Closed = { text: '', blocks: [] };

const blockParser = blocksOnly(MarkdownIt());
const blocksOf = (source: string) => blockParser.parse(source, {});

/**
 * A reply still being written. A block is drawn for good once the next one begins, so an update costs the open block
 * and not the whole reply, and the native views above it are left alone. The finished message is drawn whole by
 * `ChatMarkdown`, which settles what spans blocks (a link defined further down).
 */
export function StreamingMarkdown({
  content,
  variant,
}: {
  content: string;
  variant: MarkdownVariant;
}): React.ReactElement {
  const ref = React.useRef(NOTHING);
  let closed = content.startsWith(ref.current.text) ? ref.current : NOTHING;
  const rest = content.slice(closed.text.length);
  const open = openBlockStart(rest, blocksOf);
  if (open > 0) {
    const text = rest.slice(0, open);
    const block = (
      <React.Fragment key={closed.text.length}>{renderMarkdown(text, variant)}</React.Fragment>
    );
    closed = { text: closed.text + text, blocks: [...closed.blocks, block] };
  }
  ref.current = closed;
  return (
    <View>
      {closed.blocks}
      {renderMarkdown(rest.slice(open), variant)}
    </View>
  );
}
