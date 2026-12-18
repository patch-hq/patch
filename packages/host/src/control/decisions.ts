// Decision cards (spec/09 § `patch_decide`): the agent posts cards for the user to settle later.
// Every image is checked and published before anything is stored, so a bad card posts nothing.

import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  FEATURE_OFFERS,
  OFFER_LABELS,
  type DecisionImage,
  type FeatureOffer,
  type WireEvent,
} from '@patch/wire';
import { decide, decisions, offerFeature } from '@patch/wire/control';
import type { ServerApiRpc } from '../accountsClient.js';
import { artifactIdFor, readViewFile, type PublishArtifact } from '../artifacts.js';
import type { Daemon } from '../chatRunner.js';
import { linkFailure, refuse } from './errors.js';
import type { RouteKit } from './kit.js';

export interface DecisionsDeps {
  daemon: Daemon;
  publishArtifact: PublishArtifact;
  emitWire: (event: WireEvent) => void;
  /** The account's Agents can call you, as this host last heard it. */
  agentsCanCall: () => boolean;
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

const DELIVERED_WHILE_SNOOZED_NOTE =
  'This chat is snoozed: the user is not watching its output, but was still told about these cards.';

export function registerDecisions(app: FastifyInstance, kit: RouteKit, deps: DecisionsDeps): void {
  const { daemon, publishArtifact, emitWire } = deps;
  const { limit } = kit;

  /** Whether an offerable feature is on already, from the settings this host holds. */
  const featureOn = (feature: FeatureOffer): boolean => {
    switch (feature) {
      case 'agentCalls':
        return deps.agentsCanCall();
    }
  };

  const chatOrRefuse = (chatId: string) => {
    const state = daemon.chatState.get(chatId);
    if (!state) throw refuse(404, 'chat_not_found', `chat not found: ${chatId}`);
    return state;
  };

  kit.route(app, decide, async ({ body: { cards, callerChatId } }) => {
    limit(`decide:${callerChatId}`);
    const state = chatOrRefuse(callerChatId);

    // A path ref opens a file in the chat's folder, so it must name one that is there.
    const root = resolve(state.folder);
    cards.forEach((card, c) => {
      for (const ref of card.refs ?? []) {
        if (ref.path === undefined) continue;
        const target = resolve(join(root, ref.path));
        if (target !== root && !target.startsWith(root + sep)) {
          throw refuse(
            400,
            'invalid_input',
            `card ${c + 1}: ref ${ref.path} is outside the chat folder`,
          );
        }
        try {
          statSync(target);
        } catch {
          throw refuse(400, 'invalid_input', `card ${c + 1}: ref ${ref.path} does not exist`);
        }
      }
    });

    const read = cards.map((card, c) =>
      (card.images ?? []).map((path) => {
        let file: ReturnType<typeof readViewFile>;
        try {
          file = readViewFile(state.folder, path, []);
        } catch (err) {
          throw refuse(
            400,
            'invalid_input',
            `card ${c + 1}: image ${path}: ${(err as Error).message}`,
          );
        }
        if (file.kind !== 'image' || !file.raw || !IMAGE_TYPES.has(file.raw.contentType)) {
          throw refuse(
            400,
            'invalid_input',
            `card ${c + 1}: ${path} is not a png, jpeg, webp or gif`,
          );
        }
        return file;
      }),
    );

    const published: DecisionImage[][] = [];
    for (const files of read) {
      const images: DecisionImage[] = [];
      for (const file of files) {
        const name = basename(file.relPath);
        try {
          const { url } = await publishArtifact({
            chatId: callerChatId,
            // Keyed on the content, so a file rewritten in place gets a new URL and older cards keep theirs.
            artifactId: artifactIdFor(
              callerChatId,
              `decision\u0000${file.relPath}\u0000${createHash('sha256').update(file.raw!.base64).digest('hex')}`,
            ),
            title: name,
            path: file.relPath,
            raw: file.raw!,
          });
          images.push({ url, name });
        } catch (err) {
          throw refuse(502, 'decision_image_publish_failed', err);
        }
      }
      published.push(images);
    }

    const ids = daemon.decisions.post(
      callerChatId,
      cards.map((card, i) => ({ card, images: published[i]! })),
    );
    const first = cards[0]!.title;
    const more = cards.length > 1 ? ` and ${cards.length - 1} more` : '';
    emitWire({
      type: 'notify',
      chatId: callerChatId,
      kind: 'ask',
      message: `${state.name ?? 'A chat'}: ${first}${more}`,
      priority: 'normal',
    });
    app.log.info({ chatId: callerChatId, ids }, 'patch_decide: cards posted');
    const snoozed = state.snoozedUntil != null && state.snoozedUntil > Date.now();
    return snoozed
      ? { ok: true, ids, snoozed: true, note: DELIVERED_WHILE_SNOOZED_NOTE }
      : { ok: true, ids };
  });

  kit.route(app, offerFeature, ({ body: { feature, reason, callerChatId } }) => {
    limit(`offer:${callerChatId}`);
    const state = chatOrRefuse(callerChatId);
    if (featureOn(feature)) return { ok: true, alreadyOn: true };
    const [id] = daemon.decisions.post(callerChatId, [
      {
        card: {
          kind: 'yesno',
          title: FEATURE_OFFERS[feature].title,
          context: reason,
          labels: OFFER_LABELS,
        },
        images: [],
        offer: feature,
      },
    ]);
    emitWire({
      type: 'notify',
      chatId: callerChatId,
      kind: 'ask',
      message: `${state.name ?? 'A chat'}: ${FEATURE_OFFERS[feature].title}`,
      priority: 'normal',
    });
    app.log.info({ chatId: callerChatId, feature, id }, 'patch_offer_feature: offer posted');
    const snoozed = state.snoozedUntil != null && state.snoozedUntil > Date.now();
    return { ok: true, id, ...(snoozed ? { snoozed: true } : {}) };
  });

  kit.route(app, decisions, async ({ body: { withdraw, callerChatId } }) => {
    chatOrRefuse(callerChatId);
    const notOpen = withdraw?.length ? daemon.decisions.withdraw(callerChatId, withdraw) : [];
    const list = daemon.decisions
      .list(callerChatId)
      .slice(0, 50)
      .map((d) => ({
        id: d.id,
        kind: d.kind as 'yesno' | 'choice' | 'text' | 'answer',
        title: d.title,
        status: d.status,
        createdAt: new Date(d.createdAt).toISOString(),
        ...(d.settledAt !== undefined ? { settledAt: new Date(d.settledAt).toISOString() } : {}),
        ...(d.answer !== undefined ? { answer: d.answer } : {}),
      }));
    return { decisions: list, ...(notOpen.length > 0 ? { notOpen } : {}) };
  });
}

/**
 * spec/09 § Offering a feature that is off: Turn on writes the account setting
 * on the server. Wired onto the decision store where the host is assembled.
 */
export function offerSwitch(serverApi: ServerApiRpc): (feature: string) => Promise<void> {
  return async (feature) => {
    const known = FEATURE_OFFERS[feature as FeatureOffer];
    if (known === undefined) throw new Error(`no feature called ${feature} can be switched on`);
    let ans;
    try {
      ans = await serverApi({
        method: 'PATCH',
        path: '/api/settings/shared',
        body: { [known.setting]: true },
      });
    } catch (err) {
      throw linkFailure(err, 502);
    }
    if (ans.status >= 400) {
      throw refuse(
        ans.status,
        'settings_refused',
        `could not switch ${feature} on: server answered ${ans.status}`,
      );
    }
  };
}
