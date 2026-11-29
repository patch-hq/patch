// The permanent ElevenLabs voice agents (spec/07 § Voice). An ElevenLabs agent is a stored
// object — prompt, LLM, voice, sound, tools — so Patch keeps ONE per kind of call (the
// chat voice, the Manager voice) and every call opens a conversation on it, passing the
// per-call parts (the prompt with the chat's start context) as conversation overrides.
// Nothing is deleted when a call ends, so ElevenLabs keeps each conversation: its
// transcript and its charge breakdown can be read afterwards.
//
// The agent is created on the first call, its id remembered in a file next to the host's
// state, and updated in place when a setting that shapes it changes (voice, model, sound,
// instructions, tools). NO FALLBACK: an agent that has gone missing, or an update that
// fails, throws with the reason; a new agent is never made quietly in its place.

import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import type { Logger } from 'pino';
import { z } from 'zod';
import { throwIfProviderLimit } from './providerLimits.js';

export const ELEVENLABS_API_BASE = 'https://api.elevenlabs.io';
export type ElevenLabsFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface ElevenLabsApiDeps {
  apiKey: string;
  fetchImpl?: ElevenLabsFetch;
  apiBase?: string;
}

export async function elevenLabsApi(
  deps: ElevenLabsApiDeps,
  method: string,
  path: string,
  body?: unknown,
): Promise<unknown> {
  const doFetch: ElevenLabsFetch = deps.fetchImpl ?? ((u, i) => fetch(u, i));
  const res = await doFetch(`${deps.apiBase ?? ELEVENLABS_API_BASE}${path}`, {
    method,
    headers: {
      'xi-api-key': deps.apiKey,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  if (!res.ok) {
    throwIfProviderLimit('elevenlabs', { status: res.status, text });
    throw new ElevenLabsHttpError(method, path, res.status, text);
  }
  return text === '' ? {} : JSON.parse(text);
}

export class ElevenLabsHttpError extends Error {
  constructor(
    method: string,
    path: string,
    readonly status: number,
    text: string,
  ) {
    super(`ElevenLabs ${method} ${path} → HTTP ${status}: ${text.slice(0, 300)}`);
  }
}

const StoredAgent = z.object({
  agentId: z.string().min(1),
  toolIds: z.array(z.string().min(1)),
  fingerprint: z.string().min(1),
});
const StoredFile = z.object({ agents: z.record(StoredAgent) });
type StoredAgent = z.infer<typeof StoredAgent>;

/** What an agent is made of. `fingerprint` changes exactly when the stored agent must change. */
export interface AgentDefinition {
  /** Which permanent agent: one per kind of call. */
  key: string;
  name: string;
  /** Hashed with the tools and config to tell whether the stored agent is current. */
  settings: unknown;
  tools: Array<{ tool_config: unknown }>;
  /** `conversation_config` for the agent, given its tool ids. */
  conversationConfig: (toolIds: string[]) => Record<string, unknown>;
}

export class ElevenLabsAgentRegistry {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly file: string,
    private readonly logger: Logger,
  ) {}

  private read(): Record<string, StoredAgent> {
    if (!existsSync(this.file)) return {};
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.file, 'utf8'));
    } catch (err) {
      throw new Error(`${this.file} is not readable JSON (${(err as Error).message})`);
    }
    const parsed = StoredFile.safeParse(raw);
    if (!parsed.success) throw new Error(`${this.file} is not a valid agent record`);
    return parsed.data.agents;
  }

  private write(agents: Record<string, StoredAgent>): void {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ agents }, null, 2));
    const fd = openSync(tmp, 'r');
    fsyncSync(fd);
    closeSync(fd);
    renameSync(tmp, this.file);
  }

  /** The id of the permanent agent for `def`, created or brought up to date first. Calls queue. */
  ensure(deps: ElevenLabsApiDeps, def: AgentDefinition): Promise<string> {
    const run = this.chain.then(() => this.ensureNow(deps, def));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async ensureNow(deps: ElevenLabsApiDeps, def: AgentDefinition): Promise<string> {
    const stored = this.read()[def.key];
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([def.settings, def.tools]))
      .digest('hex');
    if (stored?.fingerprint === fingerprint) return stored.agentId;

    const toolIds: string[] = [];
    try {
      for (const t of def.tools) {
        const made = (await elevenLabsApi(deps, 'POST', '/v1/convai/tools', t)) as { id?: string };
        if (!made.id) throw new Error('ElevenLabs created a tool but returned no id');
        toolIds.push(made.id);
      }
      let agentId: string;
      const config = def.conversationConfig(toolIds);
      if (stored === undefined) {
        const created = (await elevenLabsApi(deps, 'POST', '/v1/convai/agents/create', {
          name: def.name,
          conversation_config: config,
          platform_settings: PLATFORM_SETTINGS,
        })) as { agent_id?: string };
        if (!created.agent_id)
          throw new Error('ElevenLabs created an agent but returned no agent_id');
        agentId = created.agent_id;
        this.logger.info({ key: def.key, agentId }, 'elevenlabs: permanent agent created');
      } else {
        agentId = stored.agentId;
        try {
          await elevenLabsApi(deps, 'PATCH', `/v1/convai/agents/${encodeURIComponent(agentId)}`, {
            name: def.name,
            conversation_config: config,
            platform_settings: PLATFORM_SETTINGS,
          });
        } catch (err) {
          throw this.loud(err, agentId, 'update');
        }
        this.logger.info({ key: def.key, agentId }, 'elevenlabs: permanent agent updated');
      }
      this.write({ ...this.read(), [def.key]: { agentId, toolIds, fingerprint } });
      for (const old of stored?.toolIds ?? []) {
        try {
          // A tool an agent version still references is refused unless forced.
          await elevenLabsApi(deps, 'DELETE', `/v1/convai/tools/${old}?force=true`);
        } catch (err) {
          this.logger.error(
            { toolId: old, err: (err as Error).message },
            'elevenlabs: could not delete a replaced tool — remove it in the ElevenLabs dashboard',
          );
        }
      }
      return agentId;
    } catch (err) {
      for (const id of toolIds) {
        await elevenLabsApi(deps, 'DELETE', `/v1/convai/tools/${id}?force=true`).catch((e: Error) =>
          this.logger.error(
            { toolId: id, err: e.message },
            'elevenlabs: could not delete an unused tool',
          ),
        );
      }
      throw err;
    }
  }

  /** A signed URL to open a conversation on the agent. */
  async signedUrl(deps: ElevenLabsApiDeps, agentId: string): Promise<string> {
    try {
      const signed = (await elevenLabsApi(
        deps,
        'GET',
        `/v1/convai/conversation/get-signed-url?agent_id=${encodeURIComponent(agentId)}`,
      )) as { signed_url?: string };
      if (!signed.signed_url) throw new Error('ElevenLabs returned no signed_url');
      return signed.signed_url;
    } catch (err) {
      throw this.loud(err, agentId, 'open a conversation on');
    }
  }

  private loud(err: unknown, agentId: string, doing: string): Error {
    if (err instanceof ElevenLabsHttpError && err.status === 404) {
      return new Error(
        `The permanent ElevenLabs agent ${agentId} is missing (deleted in ElevenLabs?). ` +
          `Patch will not make another quietly: remove its entry from ${this.file} to create a new one. (${err.message})`,
      );
    }
    if (err instanceof ElevenLabsHttpError) {
      return new Error(
        `Could not ${doing} the permanent ElevenLabs agent ${agentId}: ${err.message}`,
      );
    }
    return err as Error;
  }
}

/** Lets each call replace the prompt (the chat's start context); everything else is the agent's. */
const PLATFORM_SETTINGS = {
  overrides: { conversation_config_override: { agent: { prompt: { prompt: true } } } },
};
