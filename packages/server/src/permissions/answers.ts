// A person's answer to an agent access card: recorded here when it arrives on their app's own connection, and
// only then passed to the host. The host's word that a card was approved counts for nothing.

import type { Logger } from 'pino';
import type { ChatPermissionResponseEvent, CheckedDecision } from '@patch/wire';
import { groupOf, type Level, type SettingGroup } from '@patch/wire/access';
import type { SurfaceCaller } from '../caller/caller.js';
import type { CheckGate } from '../check/gate.js';
import type { Subject } from '../check/subject.js';
import { CHECK_WORDS } from '../check/words.js';
import type { Approval, Approvals } from './approvals.js';
import type { Levels } from './levels.js';

/** `pass`: hand it to the host as any answer. Otherwise nothing was recorded, and the words are for whoever answered. */
export type Answered = 'pass' | { refused: string };

/** `viaNotification`: the answer is a notification's button, which cannot show the device's check. */
export type SensitiveAnswers = (
  answer: ChatPermissionResponseEvent,
  from: { surfaceId: string; unproved?: boolean },
  viaNotification?: boolean,
) => Answered | Promise<Answered>;

/** A level that changes a setting, which needs the device's check whatever the request is. */
export const widens = (level: Level | undefined): boolean =>
  level === 'all-agents' || level === 'job';

/**
 * What a person's check is of, when they approve this waiting card: the level too, so a proof for once cannot
 * allow all agents. A request the host holds has no record here, so it is bound by its id alone.
 */
export const answerSubject = (
  approval: Pick<Approval, 'id' | 'digest' | 'card'> | { id: string; digest: ''; card: null },
  decision: CheckedDecision,
  level?: Level,
): Subject => ({
  for: 'answer',
  value: {
    approvalId: approval.id,
    digest: approval.digest,
    card: approval.card,
    decision,
    ...(level === undefined ? {} : { level }),
  },
});

/** What a level does beyond the one request. `all-agents` and `job` change settings, which only a person's answer may. */
export interface LevelEffects {
  allAgents(group: SettingGroup): void;
  job(jobId: string): void;
}

export function sensitiveAnswers(deps: {
  approvals: Approvals;
  levels: Levels;
  effects: LevelEffects;
  personsApp: (surfaceId: string) => SurfaceCaller | undefined;
  gate: Pick<CheckGate, 'required' | 'verify'>;
  log: Pick<Logger, 'info'>;
}): SensitiveAnswers {
  const { approvals, levels, effects, personsApp, gate, log } = deps;

  /** The host applies what a level changes in its own request, but it is the person's answer, with the check, that lets it. */
  const widenedByHost = (
    requestId: string,
    said: string,
    level: Level | undefined,
    surfaceId: string,
    check: ChatPermissionResponseEvent['check'],
    viaNotification: boolean | undefined,
  ): Answered | Promise<Answered> => {
    if (said === 'approve_with_edits')
      return { refused: 'This can be approved or denied, not changed.' };
    if (!gate.required()) return 'pass';
    if (viaNotification) return { refused: 'Open the chat to answer this.' };
    const subject = answerSubject(
      { id: requestId, digest: '', card: null },
      said === 'approve_with_session_allow' ? 'approve' : (said as CheckedDecision),
      level,
    );
    return gate
      .verify(surfaceId, subject, check)
      .then((verified) => (verified === 'ok' ? 'pass' : { refused: CHECK_WORDS[verified.error] }));
  };

  return ({ requestId, approve: approvedWord, decision, check, level }, from, viaNotification) => {
    const held = approvals.has(requestId);
    const said = decision ?? (approvedWord ? 'approve' : 'deny');
    // A host holds its own requests, and an allow-once or a denial of one is its alone to hear.
    if (!held && (said === 'deny' || !widens(level))) return 'pass';
    const app = from.unproved ? undefined : personsApp(from.surfaceId);
    if (!app) return { refused: 'Answer this in the Patch app, on the web or on a phone.' };
    if (!held) return widenedByHost(requestId, said, level, app.surfaceId, check, viaNotification);
    const open = approvals.waiting(requestId);
    // Answered already: the host is told, and asks the server what the answer was.
    if (!open) return 'pass';
    const logged = (): void =>
      log.info(
        {
          approvalId: requestId,
          requests: open.uses.map((u) => u.request),
          chatId: open.chatId,
          surfaceId: app.surfaceId,
          decision: said,
          ...(level === undefined ? {} : { level }),
        },
        'an agent request was answered',
      );
    if (said === 'deny') {
      approvals.answer(requestId, 'denied');
      logged();
      return 'pass';
    }
    if (said === 'approve_with_edits') {
      return { refused: 'This can be approved or denied, not changed.' };
    }
    if (level !== undefined && !open.levels.some((offer) => offer.level === level)) {
      return { refused: 'That was not one of the ways to allow this.' };
    }
    // An app from before levels meant this once by "allow for this session".
    const checked = said === 'approve_with_session_allow' ? 'approve' : (said as CheckedDecision);
    const approveNow = (): Answered => {
      const group = groupOf(open.uses[0]!) as SettingGroup;
      if (level === 'chat') levels.give(open.cardChatId, group);
      if (level === 'all-agents') effects.allAgents(group);
      if (level === 'job' && open.job !== undefined) effects.job(open.job);
      approvals.answer(requestId, { approvedBy: app.surfaceId });
      logged();
      return 'pass';
    };
    if (!gate.required()) return approveNow();
    if (viaNotification) return { refused: 'Open the chat to answer this.' };
    return gate
      .verify(app.surfaceId, answerSubject(open, checked, level), check)
      .then((verified) => {
        if (verified !== 'ok') return { refused: CHECK_WORDS[verified.error] };
        return approvals.waiting(requestId) === open ? approveNow() : 'pass';
      });
  };
}
