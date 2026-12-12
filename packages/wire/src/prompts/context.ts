// What a chat's agent was handed (BUILD-PLAN § 2). A manifest is a list of items, each saying what
// it is, who owns it, how much Patch knows about it, and where to read it. It is written as a
// `chat.context` event only when it differs from the previous one, so it costs almost nothing per
// turn. Text is not in the manifest: Patch's own pieces point at the catalogue (`promptId`), the
// rest at a content hash the host serves on request.

import { z } from 'zod';
import { openEnum } from '../openEnum.js';

/** How much Patch knows about an item. The UI prints it on every row. */
export const ContextGrade = openEnum(['exact', 'reported', 'listed', 'not_visible']);
export type ContextGrade = z.infer<typeof ContextGrade>;

export const ContextOwner = openEnum(['patch', 'user', 'third_party', 'provider', 'agent']);
export type ContextOwner = z.infer<typeof ContextOwner>;

export const ContextKind = openEnum([
  'patch_prompt',
  'note',
  'tool',
  'mcp_server',
  'file',
  'skill',
  'plugin',
  'provider_context',
  'provider',
  'judge_input',
  'not_sent',
]);
export type ContextKind = z.infer<typeof ContextKind>;

export const ContextItem = z
  .object({
    /** Stable within a manifest, so two captures can be compared item by item. */
    id: z.string().min(1),
    kind: ContextKind,
    owner: ContextOwner,
    grade: ContextGrade,
    label: z.string().min(1),
    /** Where it came from: a file path, an MCP server, a setting. */
    source: z.string(),
    /** A catalogue prompt, for `patch_prompt` and `note` items: the text comes from there. */
    promptId: z.string().min(1).optional(),
    /** An existing `chat.note` or `chat.provider_context` entry the item points at. */
    seq: z.number().int().nonnegative().optional(),
    /** sha256 of the text, when Patch holds it as a blob; the host serves it by this. */
    hash: z.string().min(1).optional(),
    bytes: z.number().int().nonnegative().optional(),
    tokens: z.number().int().nonnegative().optional(),
    /** For `not_sent`: why this provider did not get it ("ACP agents take no system prompt"). */
    reason: z.string().optional(),
    /**
     * Set when Patch tried to capture this item and could not: the panel says "unavailable: <error>"
     * on the row. An item that failed is never left out, and never shown as if it were empty.
     */
    error: z.string().min(1).optional(),
  })
  .strict();
export type ContextItem = z.infer<typeof ContextItem>;

export const ContextManifest = z
  .object({
    /** The provider the chat ran on when this was captured. */
    provider: z.string().min(1),
    capturedAt: z.number().int().nonnegative(),
    items: z.array(ContextItem),
    /** Set when the capture failed: the panel says "Context details unavailable: <error>". Never an empty success. */
    error: z.string().min(1).optional(),
  })
  .strict();
export type ContextManifest = z.infer<typeof ContextManifest>;
