// ChatMarkdown.tsx — lists in a sent message. The bubble is as wide as its
// content, so an item's text has to count towards that width.

import React from 'react';
import { describe, it, expect } from 'vitest';
import { renderRN } from './testUtils/render';
import { ChatMarkdown } from '../src/components/ChatMarkdown';
import { lightColors } from '../src/lib/theme';
import { __lastRenderer } from './stubs/markdown-display';

describe('ChatMarkdown — lists', () => {
  it.each(['bullet_list_content', 'ordered_list_content'])(
    '%s keeps its natural width and wraps within the row',
    (name) => {
      renderRN(<ChatMarkdown content={`- ${name}`} color={lightColors.ink} />);
      const { style } = __lastRenderer();
      // A positive `flex` makes Yoga start the text from zero width.
      expect(style[name]).toMatchObject({ flex: 0, flexGrow: 1, flexShrink: 1 });
      expect(style['list_item']).toMatchObject({ maxWidth: '100%' });
    },
  );
});
