// Tool arguments are strict: a key a tool does not declare is refused, naming
// the keys it does. A tool that drops an unknown key answers as if it had
// acted on it (`{label, action: 'pause'}` answered normally and paused nothing).
// One message and one rule for Patch's MCP tools and the voice's tools.

import { z } from 'zod';

/** The refusal for arguments a tool does not take. */
export function unknownArgsMessage(
  tool: string,
  unknown: readonly string[],
  accepted: readonly string[],
): string {
  const list = accepted.length > 0 ? accepted.join(', ') : 'none';
  return `${tool} does not take ${unknown.map((k) => `"${k}"`).join(', ')}. It takes: ${list}.`;
}

/** The keys of `args` that `accepted` does not name. */
export function unknownArgs(args: Record<string, unknown>, accepted: readonly string[]): string[] {
  return Object.keys(args).filter((k) => !accepted.includes(k));
}

/** An MCP tool's argument shape as a strict object that refuses unknown keys by name. */
export function strictArgsSchema(tool: string, shape: z.ZodRawShape) {
  return z
    .object(shape, {
      errorMap: (issue, ctx) =>
        issue.code === 'unrecognized_keys'
          ? { message: unknownArgsMessage(tool, issue.keys, Object.keys(shape)) }
          : { message: ctx.defaultError },
    })
    .strict();
}
