// May this chat's agent do this? Every way an agent reaches the server asks here (spec/10 § Callers).

import {
  ACTIONS,
  titleOf,
  APPROVAL_REQUIRED,
  areaOf,
  cardOf,
  chatsOf,
  everyTimeOf,
  HOST_CALLER_ID,
  inLineage,
  lastsOf,
  lineageOf,
  mayUnasked,
  SENSITIVE_ACTIONS_PROTOCOL,
  SENSITIVE_DENIAL_PROMPTS,
  SensitiveTooLong,
  type ApprovalRequired,
  type ChatSummary,
  type Names,
  type OutsideContentMode,
  type SensitiveActionsMode,
  type SensitiveRefusal,
  type SensitiveRefusalCode,
  type SensitiveUse,
} from '@patch/wire';
import type { Scope, SurfaceCaller } from '../caller/caller.js';
import type { ChatState } from '../chat-state.js';
import type { PromptText } from '../prompt-text.js';
import type { Allowances } from './allowances.js';
import type { Approval, Approvals } from './approvals.js';
import { decideAll, type Facts } from './decide.js';
import { digestOf } from './digest.js';
import type { RestrictedTurns } from './restricted-turns.js';
import { named } from './stance.js';

export type Uses = [SensitiveUse, ...SensitiveUse[]];

/** A chat's agent, as the host that sent the request says. */
export interface Asker {
  hostId: string;
  chatId: string;
  approvalId?: string | undefined;
  /** The asking turn was started by outside content. */
  restricted?: true | undefined;
}

export interface Request {
  asker: Asker;
  uses: Uses;
  /** Which part of what the uses name is read, as sent: shown on the card, and nothing to the verdict. */
  part?: string;
  /** Everything that decides what runs: hashed, so an approval cannot be spent on anything else. One that lasts is for its subject alone. */
  runs: unknown;
  /**
   * Reaching a chat in the asker's lineage is reason enough, or for a turn outside content started only what
   * `whileRestricted` lists. `marked`: a message goes with the mark of who is behind it, so such a turn may
   * send one there too. `not-enough`: it gives the chat more than it has.
   */
  lineage?: 'marked' | 'not-enough';
  /** The scopes the thing itself needs, any one of them: whoever approves must be able to do it. */
  scopes?: readonly Scope[];
  /** Only a turn outside content started is asked. */
  freeInOrdinary?: boolean;
}

export type Permission =
  /** `approver` is the person who approved this one request; absent when nobody had to be asked. */
  | { ok: true; approver?: SurfaceCaller }
  | { ok: false; refusal: ApprovalRequired | SensitiveRefusal };

export interface PermissionDeps {
  mode: () => SensitiveActionsMode;
  /** Whether a turn outside content started asks about everything, or as any other does. */
  outsideContent: () => OutsideContentMode;
  chats: Pick<ChatState, 'open'>;
  protocolOf: (hostId: string) => number | undefined;
  computerName: (hostId: string) => string | undefined;
  accountName: (accountId: string) => string | undefined;
  /** The app a person drives with this surface id, while it is signed in. */
  personsApp: (surfaceId: string) => SurfaceCaller | undefined;
  allowances: Allowances;
  approvals: Approvals;
  restrictedTurns: Pick<RestrictedTurns, 'has' | 'started' | 'onlyOutside'>;
  promptText: PromptText;
}

/** What is wrong with what a request says it would do, if anything: nobody is asked about it. */
export function invalidUse(uses: Uses): string | undefined {
  for (const { action, subject } of uses) {
    const parsed = ACTIONS[action].subject.safeParse(subject);
    if (parsed.success) continue;
    const { path, message } = parsed.error.issues[0]!;
    const { title } = ACTIONS[action];
    // A title made from the subject cannot be made from one that does not parse.
    return `${typeof title === 'string' ? title : action}: ${path.length > 0 ? `${path.join('.')}: ` : ''}${message}`;
  }
  return undefined;
}

export class Permissions {
  constructor(private readonly deps: PermissionDeps) {}

  /** Whether the chat is one the host that speaks for it holds. */
  async isItself({ hostId, chatId }: Asker): Promise<boolean> {
    return (await this.deps.chats.open(chatId))?.hostId === hostId;
  }

  /** Whether the asking turn is held to asking: outside content started it, as the host says or the server knows. */
  isRestricted({ chatId, restricted }: Asker): boolean {
    if (this.deps.outsideContent() === 'settings') return false;
    return restricted === true || this.deps.restrictedTurns.has(chatId);
  }

  /** What a turn outside content started still does in its lineage unasked. Anything not named here asks. */
  private whileRestricted(u: SensitiveUse, { lineage }: Request): boolean {
    if (u.action === 'chat.read') return true;
    if (u.action === 'chat.send') return lineage === 'marked';
    return (
      u.action === 'chat.stop' &&
      chatsOf(u).every((id) => this.deps.restrictedTurns.onlyOutside(id))
    );
  }

  /** A turn outside content started has started this chat. */
  startedRestricted(chatId: string): void {
    this.deps.restrictedTurns.started(chatId);
  }

  async permit(request: Request): Promise<Permission> {
    const { asker, uses } = request;
    const { approvals, chats } = this.deps;
    const source = await chats.open(asker.chatId);
    if (source?.hostId !== asker.hostId) return this.refuse('never_for_agents', uses);
    const restricted = this.isRestricted(asker);
    if (request.freeInOrdinary && !restricted) return { ok: true };

    const cardChatId = await this.personsChat(source);
    const chatIds = new Set(uses.flatMap(chatsOf));
    const reached = await this.rows(chatIds);
    const digest = digestOf({ uses, restricted, ...(lastsOf(uses) ? {} : { runs: request.runs }) });
    const use = { hostId: asker.hostId, chatId: asker.chatId, cardChatId, digest };

    const mode = this.deps.mode();
    const mints = onlyMints(request);
    const verdict = decideAll(
      uses.map((u): Facts => {
        const targets = chatsOf(u).map((id) => reached.get(id));
        return {
          mode,
          everyTime: mints || everyTimeOf(u),
          restricted,
          allowed: this.deps.allowances.allows(cardChatId, areaOf(u.action)),
          inLineage:
            request.lineage !== 'not-enough' &&
            (!restricted || this.whileRestricted(u, request)) &&
            targets.length > 0 &&
            targets.every((row) => row && mayUnasked(lineageOf(source), lineageOf(row), u.action)),
        };
      }),
    );
    if (verdict === 'off') return this.refuse('sensitive_off', uses);

    if (asker.approvalId !== undefined) {
      const spent = approvals.use(asker.approvalId, use);
      if (typeof spent !== 'string') return this.approved(spent, uses);
      if (verdict === 'ask' || spent === 'approval_used' || spent === 'approval_denied') {
        return this.refuse(spent, uses);
      }
    }
    if (verdict === 'allow') return { ok: true };
    const given = approvals.useGiven(use, (a) => this.approver(a) !== undefined);
    if (given) return this.approved(given, uses);

    if (this.isTooOld(asker)) {
      return this.refuse('host_too_old', uses);
    }
    return this.ask(
      request,
      use,
      {
        askedBy: source.subagentOf === undefined ? undefined : (source.name ?? source.chatId),
        everyTime: restricted || mints,
        part: request.part,
      },
      {
        chat: (id) => {
          const name = reached.get(id)?.name ?? undefined;
          return chatIds.size > 1 ? toldApart(name, id) : name;
        },
        computer: this.deps.computerName,
        account: this.deps.accountName,
      },
    );
  }

  /**
   * Which chats this chat is shown without anyone being asked: its lineage, or every chat where reading any of
   * them would not be asked about. For a call's opening words, a lookup, and a host too old to ask.
   */
  async sees(asker: Asker): Promise<(row: ChatSummary) => boolean> {
    const { hostId, chatId } = asker;
    if (chatId === HOST_CALLER_ID) return () => true;
    const source = await this.deps.chats.open(chatId);
    if (source?.hostId !== hostId) return () => false;
    const everyChat = decideAll([
      {
        mode: this.deps.mode(),
        everyTime: false,
        restricted: this.isRestricted(asker),
        allowed: this.deps.allowances.allows(await this.personsChat(source), 'other-chats'),
        inLineage: false,
      },
    ]);
    if (everyChat === 'allow') return () => true;
    return (row) => inLineage(lineageOf(source), lineageOf(row));
  }

  /** Whether nothing sensitive runs, so that no work is done towards asking. */
  isOff(): boolean {
    return this.deps.mode() === 'off';
  }

  /**
   * A file request to a computer too old to say which file it reaches. It answers a REST request alone, whose
   * reader passes on a code it does not know; `SENSITIVE_REFUSALS` is a closed list to the hosts out there.
   */
  fileHostTooOld(): { error: 'file_host_too_old'; message: string } {
    const message = this.deps.promptText('denial.sensitive-file-host-too-old', {});
    return { error: 'file_host_too_old', message };
  }

  /** Whether the host that speaks for the chat is from before cards. */
  isTooOld({ hostId }: Asker): boolean {
    return (this.deps.protocolOf(hostId) ?? 0) < SENSITIVE_ACTIONS_PROTOCOL;
  }

  /** The chat a person has open for this one: itself, or the one its subagents hang from, however deep. */
  private async personsChat({ chatId, subagentOf }: ChatSummary): Promise<string> {
    const passed = new Set([chatId]);
    let at = chatId;
    let next = subagentOf;
    while (next !== undefined && !passed.has(next)) {
      at = next;
      passed.add(at);
      next = (await this.deps.chats.open(at))?.subagentOf;
    }
    return at;
  }

  refuse(error: SensitiveRefusalCode, uses: Uses, reason?: string): Permission & { ok: false } {
    return { ok: false, refusal: this.refusal(error, uses, reason) };
  }

  refusal(error: SensitiveRefusalCode, uses?: Uses, reason?: string): SensitiveRefusal {
    const words: Record<string, string> = {
      ...(uses && !WORDED_WITHOUT_ACTION.has(error) ? { action: titleOf(uses[0]) } : {}),
      ...(reason === undefined ? {} : { reason }),
    };
    return { error, message: this.deps.promptText(SENSITIVE_DENIAL_PROMPTS[error], words) };
  }

  private ask(
    { uses, scopes }: Request,
    asked: { hostId: string; chatId: string; cardChatId: string; digest: string },
    how: Parameters<typeof cardOf>[2],
    names: Names,
  ): Permission {
    let card;
    try {
      card = cardOf(uses, names, how);
    } catch (err) {
      if (err instanceof SensitiveTooLong)
        return this.refuse('approval_too_long', uses, err.message);
      throw err;
    }
    const open = this.deps.approvals.open({
      ...asked,
      uses,
      card,
      ...(lastsOf(uses) ? { lasts: true } : {}),
      ...(scopes === undefined ? {} : { scopes: [...scopes] }),
    });
    if (typeof open === 'string') return this.refuse(open, uses);
    return {
      ok: false,
      refusal: {
        error: APPROVAL_REQUIRED,
        approvalId: open.id,
        expiresAt: open.expiresAt,
        card: open.card,
      },
    };
  }

  /** The request runs as the person who approved it, so long as they could still approve it. */
  private approved(approval: Approval, uses: Uses): Permission {
    const approver = this.approver(approval);
    return approver ? { ok: true, approver } : this.refuse('approval_not_given', uses);
  }

  private approver(approval: Approval): SurfaceCaller | undefined {
    const app = this.deps.personsApp(approval.approvedBy ?? '');
    return app && mayApprove(app, approval) ? app : undefined;
  }

  private async rows(chatIds: ReadonlySet<string>): Promise<Map<string, ChatSummary>> {
    const rows = await Promise.all([...chatIds].map((id) => this.deps.chats.open(id)));
    return new Map(rows.flatMap((row) => (row ? [[row.chatId, row] as const] : [])));
  }
}

/** The longest name a card shows whole. */
const MAX_NAME_CHARS = 120;

/** Two chats may share a title, and a card shows equal lines once. The id tells them apart, so the title is what is cut. */
const toldApart = (name: string | undefined, id: string): string =>
  named(name?.slice(0, Math.max(0, MAX_NAME_CHARS - id.length - ' ()'.length)), id);

/** The refusals whose words name no action. */
const WORDED_WITHOUT_ACTION: ReadonlySet<SensitiveRefusalCode> = new Set([
  'approval_expired',
  'never_for_agents',
]);

/** Whether only a caller that may mint makes this request: it asks every time, whatever its action says. */
const onlyMints = ({ scopes }: Pick<Request, 'scopes'>): boolean =>
  scopes?.length === 1 && scopes[0] === 'mint';

/** Whether this app could do itself what it is asked to approve. */
export const mayApprove = (app: SurfaceCaller, { scopes }: Pick<Approval, 'scopes'>): boolean =>
  !scopes || scopes.some((s) => app.scopes.includes(s));
