// What a chat's agent was handed, laid out for the panel: items grouped by where they came from,
// and the words that say how much Patch knows about each.

import type { ContextItem, ContextManifest } from './prompts/context.js';

/** The panel's sections, in order. */
export const CONTEXT_GROUPS = [
  'Patch instructions',
  'Tools',
  'MCP servers',
  'Files and skills',
  'Notes this turn',
  "Provider's own",
] as const;
export type ContextGroup = (typeof CONTEXT_GROUPS)[number];

/** Where an item belongs: a Patch prompt that was not sent stays with the prompts, a removed tool with the tools. */
export function contextGroupOf(item: ContextItem): ContextGroup {
  if (item.kind === 'note') return 'Notes this turn';
  if (item.kind === 'patch_prompt' || item.id.startsWith('prompt.')) return 'Patch instructions';
  if (item.kind === 'tool' || item.id.startsWith('tools.')) return 'Tools';
  if (item.kind === 'mcp_server') return 'MCP servers';
  if (item.kind === 'file' || item.kind === 'skill' || item.kind === 'plugin') {
    return 'Files and skills';
  }
  if (item.kind === 'provider' || item.kind === 'provider_context') return "Provider's own";
  return 'Patch instructions';
}

export interface ContextSection {
  group: ContextGroup;
  items: ContextItem[];
}

/** The manifest's items by section; a section with nothing in it is left out. */
export function groupContext(manifest: ContextManifest): ContextSection[] {
  return CONTEXT_GROUPS.map((group) => ({
    group,
    items: manifest.items.filter((i) => contextGroupOf(i) === group),
  })).filter((s) => s.items.length > 0);
}

export type GradeChip = { label: string; tone: 'ok' | 'wait' | 'bad' };

/**
 * The chip on an item: its grade, or what went wrong. A capture that failed is "Unavailable" and
 * says why; an item that was never sent says so. Never an empty or successful-looking chip.
 */
export function gradeChip(item: ContextItem): GradeChip {
  if (item.error !== undefined) return { label: 'Unavailable', tone: 'bad' };
  if (item.kind === 'not_sent') return { label: 'Not sent', tone: 'wait' };
  switch (item.grade) {
    case 'exact':
      return { label: 'Exact', tone: 'ok' };
    case 'reported':
      return { label: 'Reported', tone: 'ok' };
    case 'listed':
      return { label: 'Listed', tone: 'wait' };
    case 'not_visible':
      return { label: 'Not visible', tone: 'wait' };
    default:
      // An open enum: a grade a newer host sends is shown as it came.
      return { label: String(item.grade), tone: 'wait' };
  }
}

const OWNER_LABEL: Record<string, string> = {
  patch: 'Patch',
  user: 'You',
  third_party: 'Third party',
  provider: 'Provider',
  agent: 'Agent',
};

export const ownerLabel = (owner: string): string => OWNER_LABEL[owner] ?? owner;

/** "1.2 KB": the size of an item's text. */
export function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
