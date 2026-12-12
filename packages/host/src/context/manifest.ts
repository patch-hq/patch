// What a chat's agent was handed, as a manifest (BUILD-PLAN § 2). Pure: everything the builder needs
// is passed in, and text it wants kept goes through `sink`, so a test can run it with no disk.
//
// Every item carries its grade, the honest part:
//   exact        Patch built and sent it.
//   reported     the provider wrote it into the transcript (those are `chat.provider_context` rows;
//                this builder does not copy them).
//   listed       names, paths and sizes; Patch did not see the text Claude Code used.
//   not_visible  Patch cannot know.
//
// A section that cannot be captured becomes an item that says so, with the error. It is never
// left out and never shown as if it were empty, and a failure of the whole build is a manifest
// whose `error` is set.

import { createHash } from 'node:crypto';
import {
  GENERATED_TOOL_PROMPTS,
  PROMPT_CATALOGUE,
  providerDescriptor,
  type ContextItem,
  type ContextKind,
  type ContextManifest,
  type ContextOwner,
  type ProviderId,
} from '@patch/wire';
import type { AppendedPiece } from '../chat/appendedPrompt.js';
import type { ContextTraits } from '../harnesses.js';

/** Keeps text under its hash; the host's `ContextStore.put`, or an in-memory one in tests. */
export type Sink = (text: string) => { hash: string; bytes: number };

// ---------- what Claude Code reports ----------

/** The parts of Claude Code's `init` message the manifest reads. */
export interface ClaudeInit {
  model: string | undefined;
  version: string | undefined;
  tools: string[];
  mcpServers: Array<{ name: string; status: string }>;
  skills: string[];
  plugins: Array<{ name: string; path: string }>;
  outputStyle: string | undefined;
}

export type ParsedInit = { ok: true; init: ClaudeInit } | { ok: false; error: string };

/** Read an `init` message, refusing one that lacks what the manifest needs rather than guessing. */
export function parseInit(raw: unknown): ParsedInit {
  if (typeof raw !== 'object' || raw === null)
    return { ok: false, error: 'init was not an object' };
  const m = raw as Record<string, unknown>;
  const strings = (v: unknown): string[] | undefined =>
    Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : undefined;
  const tools = strings(m['tools']);
  if (tools === undefined) return { ok: false, error: 'init carried no tool list' };
  const servers = m['mcp_servers'];
  if (!Array.isArray(servers)) return { ok: false, error: 'init carried no MCP server list' };
  const mcpServers: ClaudeInit['mcpServers'] = [];
  for (const s of servers) {
    const o = s as Record<string, unknown> | null;
    if (typeof o?.['name'] !== 'string' || typeof o['status'] !== 'string') {
      return { ok: false, error: 'init listed an MCP server without a name and status' };
    }
    mcpServers.push({ name: o['name'], status: o['status'] });
  }
  const skills = strings(m['skills']) ?? [];
  const plugins: ClaudeInit['plugins'] = [];
  for (const p of Array.isArray(m['plugins']) ? m['plugins'] : []) {
    const o = p as Record<string, unknown> | null;
    if (typeof o?.['name'] === 'string' && typeof o['path'] === 'string') {
      plugins.push({ name: o['name'], path: o['path'] });
    }
  }
  return {
    ok: true,
    init: {
      model: typeof m['model'] === 'string' ? m['model'] : undefined,
      version: typeof m['claude_code_version'] === 'string' ? m['claude_code_version'] : undefined,
      tools,
      mcpServers,
      skills,
      plugins,
      outputStyle: typeof m['output_style'] === 'string' ? m['output_style'] : undefined,
    },
  };
}

/** The subset of `query.getContextUsage()` the manifest reads: sizes and names, never text. */
export interface ContextUsage {
  memoryFiles?: Array<{ path: string; type: string; tokens: number }>;
  mcpTools?: Array<{ name: string; serverName: string; tokens: number; isLoaded?: boolean }>;
  systemPromptSections?: Array<{ name: string; tokens: number }>;
  skills?: { skillFrontmatter: Array<{ name: string; source: string; tokens: number }> };
}

// ---------- what Patch read off disk ----------

/** One file Claude Code reads itself, which Patch read as well so the user can see it. */
export interface FileRead {
  /** Stable within the manifest: the path. */
  path: string;
  label: string;
  kind: Extract<ContextKind, 'file' | 'skill'>;
  owner: Extract<ContextOwner, 'user' | 'third_party'>;
  /** Where it came from in words ("project CLAUDE.md"). */
  origin: string;
  /** The text, or why it could not be read. */
  result: { ok: true; text: string } | { ok: false; error: string };
}

/** A part of the capture that failed before it could produce items. */
export interface SectionFailure {
  section: string;
  error: string;
}

export interface McpServerListing {
  name: string;
  /** 'patch' is Patch's own tools server. */
  owner: Extract<ContextOwner, 'patch' | 'third_party'>;
  transport: 'stdio' | 'http';
  /** The command or URL, as a person would recognise the server. */
  where: string;
}

export interface CaptureInputs {
  provider: ProviderId;
  /** How this provider's chat is recorded; read in place of the provider's name. */
  traits: ContextTraits;
  cwd: string;
  /** Exactly what the turn appended: the join of these is what the provider was sent. */
  pieces: readonly AppendedPiece[];
  /** The user's replacement for the base system prompt, when they set one. */
  systemPrompt: string | undefined;
  /** The user's edits of the Patch tools' text (catalogue ids `tool.*` and `tools.*`). */
  toolEdits: Readonly<Record<string, string>>;
  /** What Patch switched off for this chat: the always-inert native tools and the user's own choices. */
  nativeRemovals: readonly string[];
  /** The servers Patch passed, exactly. */
  mcpServers: readonly McpServerListing[];
  /** Patch's own tools server is switched off on this host. */
  patchMcpOff: boolean;
  /** The skill catalogue handed over as text each turn, for a provider that takes one. */
  skillCatalogue: string | undefined;
  files: readonly FileRead[];
  failures: readonly SectionFailure[];
  /**
   * The `instructions` each server gave Patch's own connection. `null`: the server gave none.
   * Absent: Patch has not connected to it.
   */
  mcpInstructions: Readonly<Record<string, string | null>>;
  /** For a provider that reports its start-up (`traits.reportsInit`): that report, or why it could not be read. Absent: none seen yet. */
  init: ParsedInit | undefined;
  usage: ContextUsage | undefined;
}

export interface Built {
  manifest: ContextManifest;
  /** Every blob the manifest names, so the store can hold them. */
  blobs: string[];
}

/** The manifest's identity: everything but the time, so an unchanged capture is not a new one. */
export function manifestHash(m: ContextManifest): string {
  return createHash('sha256')
    .update(JSON.stringify({ provider: m.provider, items: m.items, error: m.error ?? null }))
    .digest('hex');
}

const utf8 = (s: string): number => Buffer.byteLength(s, 'utf8');

class Items {
  readonly list: ContextItem[] = [];
  readonly blobs: string[] = [];
  private readonly ids = new Set<string>();

  constructor(private readonly sink: Sink) {}

  add(item: ContextItem): void {
    if (this.ids.has(item.id)) throw new Error(`two items called ${item.id}`);
    this.ids.add(item.id);
    this.list.push(item);
  }

  /** Keep `text` and return the fields that point at it. */
  keep(text: string): { hash: string; bytes: number } {
    const stored = this.sink(text);
    this.blobs.push(stored.hash);
    return stored;
  }

  /** Run one section; a failure becomes an item that says so. */
  section(name: string, kind: ContextKind, owner: ContextOwner, run: () => void): void {
    const before = this.list.length;
    try {
      run();
    } catch (err) {
      // Whatever it added before failing is dropped with it: half a section is a wrong section.
      this.list.length = before;
      this.add(unavailable(name, kind, owner, err instanceof Error ? err.message : String(err)));
    }
  }
}

function unavailable(
  name: string,
  kind: ContextKind,
  owner: ContextOwner,
  error: string,
): ContextItem {
  return {
    id: `unavailable.${name}`,
    kind,
    owner,
    grade: 'not_visible',
    label: `${name} (unavailable)`,
    source: '',
    error,
  };
}

const edited = (text: string, id: string): boolean =>
  PROMPT_CATALOGUE.has(id) ? PROMPT_CATALOGUE.get(id).default !== text : true;

/** Build the manifest. Never throws: a failure is in the manifest. */
export function buildManifest(inputs: CaptureInputs, sink: Sink, now: number): Built {
  const items = new Items(sink);
  try {
    const { capabilities: caps, label } = providerDescriptor(inputs.provider);

    items.section('Patch prompts', 'patch_prompt', 'patch', () => {
      for (const piece of inputs.pieces) {
        const entry = PROMPT_CATALOGUE.get(piece.id);
        if (!caps.systemPrompt) {
          items.add({
            id: `prompt.${piece.id}`,
            kind: 'not_sent',
            owner: 'patch',
            grade: 'exact',
            label: entry.title,
            source: 'Patch prompt catalogue',
            promptId: piece.id,
            reason: `${label} takes no system prompt, so Patch did not send this`,
          });
          continue;
        }
        const changed = edited(piece.text, piece.id);
        items.add({
          id: `prompt.${piece.id}`,
          kind: 'patch_prompt',
          owner: 'patch',
          grade: 'exact',
          label: entry.title,
          source: changed
            ? 'Patch prompt, as edited or filled in'
            : 'Patch prompt catalogue default',
          promptId: piece.id,
          // An unedited default is the catalogue's; only text that differs from it is kept.
          ...(changed ? items.keep(piece.text) : { bytes: utf8(piece.text) }),
        });
      }
      if (inputs.systemPrompt !== undefined && inputs.systemPrompt !== '') {
        items.add({
          id: 'prompt.agent.system-prompt',
          kind: 'patch_prompt',
          owner: 'user',
          grade: 'exact',
          label: 'Base system prompt (replaced by the user)',
          source: 'Settings → Provider settings',
          promptId: 'agent.system-prompt',
          ...items.keep(inputs.systemPrompt),
        });
      }
    });

    items.section('Patch tools', 'tool', 'patch', () => {
      if (inputs.patchMcpOff) {
        items.add({
          id: 'tools.patch',
          kind: 'not_sent',
          owner: 'patch',
          grade: 'exact',
          label: "Patch's tools",
          source: 'Settings → MCP',
          reason:
            "Patch's own tools are not available to this chat (switched off in Settings → MCP, or not running on this host)",
        });
        return;
      }
      const count = GENERATED_TOOL_PROMPTS.patch.length;
      items.add({
        id: 'tools.patch',
        kind: 'tool',
        owner: 'patch',
        grade: 'exact',
        label: `Patch's tools (${count})`,
        source: 'Patch tool descriptions in the catalogue',
        promptId: 'tools.server-instructions',
      });
      for (const [id, text] of Object.entries(inputs.toolEdits).sort(([a], [b]) =>
        a.localeCompare(b),
      )) {
        items.add({
          id: `prompt.${id}`,
          kind: 'patch_prompt',
          owner: 'user',
          grade: 'exact',
          label: PROMPT_CATALOGUE.has(id) ? PROMPT_CATALOGUE.get(id).title : id,
          source: 'Edited in Settings → Prompts',
          promptId: id,
          ...items.keep(text),
        });
      }
    });

    items.section('Native tools removed', 'tool', 'patch', () => {
      if (!caps.disableNativeTools) {
        items.add({
          id: 'tools.native-removals',
          kind: 'not_sent',
          owner: 'patch',
          grade: 'exact',
          label: 'Native tools Patch replaces',
          source: '',
          reason: `${label} cannot have its own tools switched off`,
        });
        return;
      }
      const names = [...new Set(inputs.nativeRemovals)].sort();
      items.add({
        id: 'tools.native-removals',
        kind: 'tool',
        owner: 'patch',
        grade: 'exact',
        label: `Native tools removed (${names.length})`,
        source: 'Patch switches these off so its own versions are used',
        ...items.keep(names.join('\n')),
      });
    });

    items.section('MCP servers', 'mcp_server', 'third_party', () => {
      const status = new Map(
        inputs.init?.ok ? inputs.init.init.mcpServers.map((s) => [s.name, s.status]) : [],
      );
      for (const s of inputs.mcpServers) {
        const st = status.get(s.name);
        items.add({
          id: `mcp.${s.name}`,
          kind: 'mcp_server',
          owner: s.owner,
          grade: 'exact',
          label: s.name,
          source: `${s.transport}: ${s.where}${st !== undefined ? ` (Claude Code: ${st})` : ''}`,
        });
        mcpInstructionsItem(items, s.name, s.owner, inputs.mcpInstructions, inputs.patchMcpOff);
      }
      // A server Claude Code loaded on its own, which Patch did not pass.
      if (inputs.init?.ok) {
        const passed = new Set(inputs.mcpServers.map((s) => s.name));
        for (const s of inputs.init.init.mcpServers) {
          if (passed.has(s.name)) continue;
          items.add({
            id: `mcp.${s.name}`,
            kind: 'mcp_server',
            owner: 'third_party',
            grade: 'listed',
            label: s.name,
            source: `Claude Code loaded this itself (${s.status})`,
          });
          mcpInstructionsItem(items, s.name, 'third_party', inputs.mcpInstructions, false);
        }
        // Token sizes, when Claude Code was asked for them.
        const perServer = new Map<string, number>();
        for (const t of inputs.usage?.mcpTools ?? []) {
          perServer.set(t.serverName, (perServer.get(t.serverName) ?? 0) + t.tokens);
        }
        for (const item of items.list) {
          const tokens = item.id.startsWith('mcp.') ? perServer.get(item.label) : undefined;
          if (tokens !== undefined && item.kind === 'mcp_server') item.tokens = tokens;
        }
      }
    });

    if (inputs.traits.reportsInit) initSections(items, inputs, label);
    skillCatalogueSection(items, inputs);
    ownSections(items, inputs);

    items.section('Files', 'file', 'user', () => {
      const tokens = new Map((inputs.usage?.memoryFiles ?? []).map((f) => [f.path, f.tokens]));
      for (const f of inputs.files) {
        if (!f.result.ok) {
          items.add({
            id: `file.${f.path}`,
            kind: f.kind,
            owner: f.owner,
            grade: 'not_visible',
            label: f.label,
            source: f.path,
            error: f.result.error,
          });
          continue;
        }
        items.add({
          id: `file.${f.path}`,
          kind: f.kind,
          owner: f.owner,
          // Claude Code read this itself; this is the file as Patch found it, never proof of the same bytes.
          grade: 'listed',
          label: f.label,
          source: `${f.origin}: ${f.path}`,
          ...items.keep(f.result.text),
          ...(tokens.has(f.path) ? { tokens: tokens.get(f.path)! } : {}),
        });
      }
    });

    for (const failure of inputs.failures) {
      items.add(unavailable(failure.section, 'file', 'user', failure.error));
    }
  } catch (err) {
    // Not one section but the build itself: say so, and keep no items that might be half of a picture.
    const error = err instanceof Error ? err.message : String(err);
    return {
      manifest: { provider: inputs.provider, capturedAt: now, items: [], error },
      blobs: [],
    };
  }
  return {
    manifest: { provider: inputs.provider, capturedAt: now, items: items.list },
    blobs: [...new Set(items.blobs)],
  };
}

function mcpInstructionsItem(
  items: Items,
  server: string,
  owner: ContextOwner,
  known: Readonly<Record<string, string | null>>,
  patchOff: boolean,
): void {
  // Patch's own server states its instructions through the catalogue, not through a connection.
  if (owner === 'patch') {
    if (!patchOff) {
      items.add({
        id: `mcp.${server}.instructions`,
        kind: 'mcp_server',
        owner: 'patch',
        grade: 'exact',
        label: `${server}: what the server says about itself`,
        source: 'Patch prompt catalogue',
        promptId: 'tools.server-instructions',
      });
    }
    return;
  }
  const text = known[server];
  if (text === undefined) {
    items.add({
      id: `mcp.${server}.instructions`,
      kind: 'mcp_server',
      owner: 'third_party',
      grade: 'not_visible',
      label: `${server}: server instructions`,
      source: 'Patch has not connected to this server, so it cannot say whether it gave any',
    });
  } else if (text !== null) {
    items.add({
      id: `mcp.${server}.instructions`,
      kind: 'mcp_server',
      owner: 'third_party',
      grade: 'listed',
      label: `${server}: server instructions`,
      source: "As listed by Patch's own connection to the server",
      ...items.keep(text),
    });
  }
}

function initSections(items: Items, inputs: CaptureInputs, label: string): void {
  items.section('Start-up report', 'provider', 'provider', () => {
    const init = inputs.init;
    if (init === undefined) {
      items.add({
        id: 'provider.init',
        kind: 'provider',
        owner: 'provider',
        grade: 'not_visible',
        label: 'What the provider reported at start-up',
        source: `${label} has not reported its start-up details for this chat yet`,
      });
      return;
    }
    if (!init.ok) throw new Error(`${label}'s start-up message could not be read: ${init.error}`);
    const { init: i } = init;
    items.add({
      id: 'provider.preset',
      kind: 'provider',
      owner: 'provider',
      grade: 'not_visible',
      label: `${label} system prompt${i.version ? ` (version ${i.version})` : ''}`,
      source: 'Text not available to Patch; it changes with the provider version',
    });
    for (const s of inputs.usage?.systemPromptSections ?? []) {
      items.add({
        id: `provider.section.${s.name}`,
        kind: 'provider',
        owner: 'provider',
        grade: 'listed',
        label: `System prompt section: ${s.name}`,
        source: `Size reported by ${label}; text not available to Patch`,
        tokens: s.tokens,
      });
    }
    const builtin = i.tools.filter((t) => !t.startsWith('mcp__')).sort();
    items.add({
      id: 'provider.tools',
      kind: 'tool',
      owner: 'provider',
      grade: 'listed',
      label: `${label}'s own tools (${builtin.length})`,
      source: `Names as reported by ${label}; descriptions not available to Patch`,
      ...items.keep(builtin.join('\n')),
    });
    const bySource = new Map(
      (inputs.usage?.skills?.skillFrontmatter ?? []).map((s) => [s.name, s]),
    );
    const found = new Set(inputs.files.filter((f) => f.kind === 'skill').map((f) => f.label));
    for (const name of [...i.skills].sort()) {
      // A skill Patch found on disk is a file item already. A `plugin:name` skill comes from a
      // plugin; any other name is the provider's own, or one it loaded from a folder Patch does
      // not read, so it is not claimed as anyone else's.
      if (found.has(name)) continue;
      const usage = bySource.get(name);
      const fromPlugin = usage?.source === 'plugin' || name.includes(':');
      items.add({
        id: `skill.${name}`,
        kind: 'skill',
        owner: fromPlugin ? 'third_party' : 'provider',
        grade: 'listed',
        label: name,
        source: usage
          ? `${label}: ${usage.source}`
          : fromPlugin
            ? `Name as reported by ${label}`
            : `Name as reported by ${label}; built in, or from a folder Patch does not read`,
        ...(usage ? { tokens: usage.tokens } : {}),
      });
    }
    for (const p of [...i.plugins].sort((a, b) => a.name.localeCompare(b.name))) {
      items.add({
        id: `plugin.${p.name}`,
        kind: 'plugin',
        owner: 'third_party',
        grade: 'listed',
        label: p.name,
        source: p.path,
      });
    }
    if (i.outputStyle !== undefined) {
      items.add({
        id: 'provider.output-style',
        kind: 'provider',
        owner: 'provider',
        grade: 'listed',
        label: `Output style: ${i.outputStyle}`,
        source: `Name as reported by ${label}; text not available to Patch`,
      });
    }
  });
}

function skillCatalogueSection(items: Items, inputs: CaptureInputs): void {
  if (!inputs.traits.skillCatalogueAsText || inputs.skillCatalogue === undefined) return;
  const catalogue = inputs.skillCatalogue;
  items.section('Skill catalogue', 'skill', 'patch', () => {
    items.add({
      id: 'skill-catalogue',
      kind: 'skill',
      owner: 'patch',
      grade: 'exact',
      label: 'Skill catalogue sent on every turn',
      source: 'Built from .claude/skills each turn',
      promptId: 'agent.codex-skill-catalogue',
      ...items.keep(catalogue),
    });
  });
}

/** What the provider reads itself and Patch is not given, and what little Patch does hand it. */
function ownSections(items: Items, inputs: CaptureInputs): void {
  const { ownInstructions, listsWorkingFolder } = inputs.traits;
  if (!ownInstructions && !listsWorkingFolder) return;
  items.section('Provider context', 'provider', 'provider', () => {
    if (listsWorkingFolder) {
      items.add({
        id: 'provider.cwd',
        kind: 'provider',
        owner: 'patch',
        grade: 'exact',
        label: 'Working folder',
        source: inputs.cwd,
      });
    }
    if (ownInstructions) {
      items.add({
        id: ownInstructions.id,
        kind: 'provider',
        owner: 'provider',
        grade: 'not_visible',
        label: ownInstructions.label,
        source: ownInstructions.source,
      });
    }
  });
}
