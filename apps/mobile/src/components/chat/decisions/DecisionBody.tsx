// What a card says, whichever way it is answered (spec/15 § Decision cards): its title, context, images, items, refs
// and draft. The dock and the Inbox draw the same body.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import type { DecisionView } from '@patch/wire';
import { radii, space, typography, useTheme } from '../../../lib/theme';
import { ChatMarkdown } from '../../ChatMarkdown';
import { ServedImage } from '../timeline/ServedImage';
import { ZoomableImageViewer } from '../timeline/ZoomableImageViewer';
import { TodoItems } from '../TodoItems';
import { DecisionDraft } from './DecisionDraft';
import { DecisionRefs } from './DecisionRefs';
import { FormQuestions } from './FormQuestions';
import { settleCard } from './settle';

export function DecisionBody({
  chatId,
  card,
}: {
  chatId: string;
  card: DecisionView;
}): React.ReactElement {
  const colors = useTheme();
  const [viewer, setViewer] = React.useState<{ url: string; name: string } | null>(null);
  // Items ticked here that the host has not yet confirmed.
  const [ticking, setTicking] = React.useState<ReadonlySet<string>>(new Set());
  const tick = async (item: string): Promise<void> => {
    setTicking((t) => new Set(t).add(item));
    if (!(await settleCard(chatId, card.id, { action: 'tick', item }))) {
      setTicking((t) => new Set([...t].filter((id) => id !== item)));
    }
  };
  return (
    <View style={{ gap: space.md }}>
      <Text
        testID="decision-title"
        accessibilityRole="header"
        style={{ ...typography.rowTitle, fontSize: 17, lineHeight: 23, color: colors.ink }}
      >
        {card.title}
      </Text>
      {card.context ? (
        <View testID="decision-context">
          <ChatMarkdown content={card.context} color={colors.ink2} selectable={false} />
        </View>
      ) : null}
      {card.images && card.images.length > 0 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
          {card.images.map((img, i) => (
            <Pressable
              key={`${i}-${img.url}`}
              testID="decision-image"
              accessibilityRole="imagebutton"
              accessibilityLabel={`View ${img.name}`}
              onPress={() => setViewer({ url: img.url, name: img.name })}
            >
              <ServedImage
                url={img.url}
                style={{ width: 140, height: 140, borderRadius: radii.sm }}
                resizeMode="cover"
                accessibilityLabel={img.name}
              />
            </Pressable>
          ))}
        </View>
      ) : null}
      {card.items ? <TodoItems items={card.items} ticking={ticking} onTick={tick} /> : null}
      {card.refs && card.refs.length > 0 ? <DecisionRefs refs={card.refs} /> : null}
      {card.questions ? <FormQuestions chatId={chatId} card={card} /> : null}
      {card.draft ? <DecisionDraft chatId={chatId} cardId={card.id} draft={card.draft} /> : null}
      {viewer ? (
        <ZoomableImageViewer url={viewer.url} name={viewer.name} onClose={() => setViewer(null)} />
      ) : null}
    </View>
  );
}
