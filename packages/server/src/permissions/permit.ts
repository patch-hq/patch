// May this chat's agent do this? Every way an agent reaches the server asks here (spec/10 § Agent access).

import {
  AGENT_ACCESS_PROTOCOL,
  HOST_CALLER_ID,
  inLineage,
  lineageOf,
  mayUnasked,
  type ChatSummary,
} from '@patch/wire';
import {
  APPROVAL_REQUIRED,
  cardOf,
  chatsOf,
  everyTimeOf,
  groupOf,
  isSettingGroup,
  lastsOf,
  levelsOf,
  REFUSAL_PROMPTS,
  REQUESTS,
  titleOf,
  TooLong,
  type AccessSetting,
  type ApprovalRequired,
  type Names,
  type Refusal,
  type RefusalCode,
  type SettingGroup,
  type Use,
} from '@patch/wire/access';
import type { SurfaceCaller } from '../caller/caller.js';
import type { ChatState } from '../chat-state.js';
import type { PromptText } from '../prompt-text.js';
import type { Approval, Approvals } from './approvals.js';
import { decideAll, type Facts } from './decide.js';
import { digestOf } from './digest.js';
import type { Levels } from './levels.js';
import type { RestrictedTurns } from './restricted-turns.js';
import { named } from './stance.js';

export type Uses = [Use, ...Use[]];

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
  /** Everything that decides what runs: hashed, so an approval cannot be spent on anything else. One that lasts is for its subject alone. */
  runs: unknown;
  /** What the request holds beyond what its entry says, for the card. Secrets are already hidden. */
  sent?: Readonly<Record<string, string>>;
  /**
   * Reaching a chat in the asker's lineage is reason enough, or for a turn outside content started only what
   * `whileRestricted` lists. `marked`: a message goes with the mark of who is behind it, so such a turn may
   * send one there too. `not-enough`: it gives the chat more than it has.
   */
  lineage?: 'marked' | 'not-enough';
  /** It asks whatever its group is set to: the route is one the device check covers, and the check is required. */
  every?: boolean;
  /** Only a turn outside content is asked. */
  freeInOrdinary?: boolean;
}

export type Permission =
  /** `approver` is the person who approved this one request; absent when nobody had to be asked. */
  { ok: true; approver?: SurfaceCaller } | { ok: false; refusal: ApprovalRequired | Refusal };

export interface PermissionDeps {
  setting: (group: SettingGroup) => AccessSetting;
  /** Whether work from this job or subscription, or from none, always asks; `marked` when it carries a restricted mark. */
  alwaysAsks: (jobId: string | undefined, marked: boolean) => boolean;
  chats: Pick<ChatState, 'open'>;
  protocolOf: (hostId: string) => number | undefined;
  computerName: (hostId: string) => string | undefined;
  accountName: (accountId: string) => string | undefined;
  /** The app a person drives with this surface id, while it is signed in. */
  personsApp: (surfaceId: string) => SurfaceCaller | undefined;
  levels: Levels;
  approvals: Approvals;
  restrictedTurns: Pick<RestrictedTurns, 'has' | 'jobOf' | 'grantable' | 'started' | 'onlyOutside'>;
  promptText: PromptText;
}

/** What is wrong with what a request says it would do, if anything: nobody is asked about it. */
export function invalidUse(uses: Uses): string | undefined {
  for (const { request, subject } of uses) {
    const def = REQUESTS[request];
    // The host decides its own groups: a card for one is never the server's to hold.
    if (!isSettingGroup(def.group))
      return `${def.title}: the ${def.group} group is the host's to decide`;
    const parsed = def.subject.safeParse(subject);
    if (parsed.success) continue;
    const { path, message } = parsed.error.issues[0]!;
    return `${def.title}: ${path.length > 0 ? `${path.join('.')}: ` : ''}${message}`;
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
    const marked = restricted === true || this.deps.restrictedTurns.has(chatId);
    return marked && this.deps.alwaysAsks(this.deps.restrictedTurns.jobOf(chatId), true);
  }

  /** What a turn outside content started still does in its lineage unasked. Anything not named here asks. */
  private whileRestricted({ request, subject }: Use, { lineage }: Request): boolean {
    if (request === 'chat.read') return true;
    if (request === 'chat.send') return lineage === 'marked';
    return (
      request === 'chat.stop' &&
      chatsOf({ request, subject }).every((id) => this.deps.restrictedTurns.onlyOutside(id))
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
    const spend = { hostId: asker.hostId, chatId: asker.chatId, cardChatId, digest };

    const every = request.every === true || uses.some(everyTimeOf);
    const verdict = decideAll(
      uses.map((u): Facts => {
        const group = groupOf(u) as SettingGroup;
        const targets = chatsOf(u).map((id) => reached.get(id));
        return {
          setting: this.deps.setting(group),
          own:
            request.lineage !== 'not-enough' &&
            (!restricted || this.whileRestricted(u, request)) &&
            targets.length > 0 &&
            targets.every((row) => row && mayUnasked(lineageOf(source), lineageOf(row), u.request)),
          restricted,
          every,
          level: this.deps.levels.has(cardChatId, group, restricted),
        };
      }),
    );
    if (verdict === 'off') return this.refuse('sensitive_off', uses);

    if (asker.approvalId !== undefined) {
      const spent = approvals.use(asker.approvalId, spend);
      if (typeof spent !== 'string') return this.approved(spent, uses);
      if (verdict === 'ask' || spent === 'approval_used' || spent === 'approval_denied') {
        return this.refuse(spent, uses);
      }
    }
    if (verdict === 'allow') return { ok: true };

    if (this.isTooOld(asker)) return this.refuse('host_too_old', uses);
    const job = restricted ? this.deps.restrictedTurns.jobOf(asker.chatId) : undefined;
    let card;
    try {
      card = cardOf(
        uses,
        {
          chat: (id) => {
            const name = reached.get(id)?.name ?? undefined;
            return chatIds.size > 1 ? toldApart(name, id) : name;
          },
          computer: this.deps.computerName,
          account: this.deps.accountName,
        } satisfies Names,
        {
          askedBy: source.subagentOf === undefined ? undefined : (source.name ?? source.chatId),
          sent: request.sent,
        },
      );
    } catch (err) {
      if (err instanceof TooLong) return this.refuse('approval_too_long', uses, err.message);
      throw err;
    }
    const groupsAllow = uses.every(
      (u) => this.deps.setting(groupOf(u) as SettingGroup) === 'allow',
    );
    const open = approvals.open({
      ...spend,
      uses,
      card,
      levels: every
        ? []
        : levelsOf(uses, {
            restricted,
            job: groupsAllow && this.deps.restrictedTurns.grantable(asker.chatId),
          }),
      ...(restricted ? { restricted: true as const } : {}),
      ...(job === undefined ? {} : { job }),
      ...(lastsOf(uses) ? { lasts: true } : {}),
    });
    if (typeof open === 'string') return this.refuse(open, uses);
    return {
      ok: false,
      refusal: {
        error: APPROVAL_REQUIRED,
        approvalId: open.id,
        card: open.card,
        levels: open.levels,
      },
    };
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
    const restricted = this.isRestricted(asker);
    const everyChat = decideAll([
      {
        setting: this.deps.setting('patch'),
        own: false,
        restricted,
        every: false,
        level: this.deps.levels.has(await this.personsChat(source), 'patch', restricted),
      },
    ]);
    if (everyChat === 'allow') return () => true;
    return (row) => inLineage(lineageOf(source), lineageOf(row));
  }

  /** Whether nothing in Control Patch runs, so that no work is done towards asking. */
  isOff(): boolean {
    return this.deps.setting('patch') === 'off';
  }

  /**
   * A file request to a computer too old to say which file it reaches. It answers a REST request alone, whose
   * reader passes on a code it does not know; the refusals are a closed list to the hosts out there.
   */
  fileHostTooOld(): { error: 'file_host_too_old'; message: string } {
    const message = this.deps.promptText('denial.sensitive-file-host-too-old', {});
    return { error: 'file_host_too_old', message };
  }

  /** Whether the host that speaks for the chat is from before agent access. */
  isTooOld({ hostId }: Pick<Asker, 'hostId'>): boolean {
    return (this.deps.protocolOf(hostId) ?? 0) < AGENT_ACCESS_PROTOCOL;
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

  refuse(error: RefusalCode, uses: Uses, reason?: string): Permission & { ok: false } {
    return { ok: false, refusal: this.refusal(error, uses, reason) };
  }

  /** `uses`: what was asked, when it is known; a host too old to ask is refused before its request is read. */
  refusal(error: RefusalCode, uses?: Uses, reason?: string): Refusal {
    const words: Record<string, string> = {
      ...(error === 'never_for_agents' ? {} : { action: uses ? titleOf(uses[0]) : 'This request' }),
      ...(reason === undefined ? {} : { reason }),
    };
    return { error, message: this.deps.promptText(REFUSAL_PROMPTS[error], words) };
  }

  /** The request runs as the person who approved it, so long as their app is still signed in. */
  private approved(approval: Approval, uses: Uses): Permission {
    const approver = this.deps.personsApp(approval.approvedBy ?? '');
    return approver ? { ok: true, approver } : this.refuse('approval_signed_out', uses);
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
