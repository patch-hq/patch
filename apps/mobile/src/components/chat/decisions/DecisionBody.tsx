// What a card says, whichever way it is answered (spec/15 § Decision cards): its title, context, images, items, refs
// and draft. The dock and the Inbox draw the same body.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { imagePreview, useGallery } from '@patch/client';
import type { DecisionView } from '@patch/wire';
import { radii, space, typography, useTheme } from '../../../lib/theme';
import { ChatMarkdown } from '../../ChatMarkdown';
import { ServedImage } from '../timeline/ServedImage';
import { PreviewViewer } from '../../preview/PreviewViewer';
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
  const { gallery, show } = useGallery();
  const images = (card.images ?? []).map((img) => imagePreview(img.url, img.name));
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
      {images.length > 0 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
          {images.map((img, i) => (
            <Pressable
              key={`${i}-${img.url}`}
              testID="decision-image"
              accessibilityRole="imagebutton"
              accessibilityLabel={`View ${img.name}`}
              onPress={() => show(images, img.url)}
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
      {gallery ? <PreviewViewer gallery={gallery} /> : null}
    </View>
  );
}
