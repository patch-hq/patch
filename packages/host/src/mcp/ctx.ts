import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { RouteDef, RouteInput, RouteResult } from '@patch/wire/control';

export const CHAT_ID_PARAM = "The target chat's id (from patch_list_chats).";

type TextResult = { content: { type: 'text'; text: string }[] };

/** What every tool file is given: the server to register on, who is calling, and the way to reach the host. */
export interface ToolCtx {
  server: McpServer;
  /** The chat this process serves, and the side branch of its turn (spec/04 § Branching), if any. */
  caller: { chatId: string; branchId?: string };
  /** Calls a control route on the host, retrying what is worth retrying. */
  call<D extends RouteDef>(entry: D, input: RouteInput<D>): Promise<RouteResult<D>>;
  /** `call`, answered as the tool result: the route's result as JSON text. */
  run<D extends RouteDef>(entry: D, input: RouteInput<D>): Promise<TextResult>;
  /** Lists the gated browser tools, once `patch_browser_open` has succeeded. */
  enableBrowserTools(): void;
  /** Lists the gated screen tools, once `patch_screen_status` has answered. */
  enableScreenTools(): void;
}

export function toolResult(payload: unknown): TextResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
}

/** `o` without its `undefined` fields, so an optional tool argument is absent from the request, not null. */
export function definedOnly<T extends Record<string, unknown>>(
  o: T,
): { [K in keyof T as undefined extends T[K] ? never : K]: T[K] } & {
  [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<T[K], undefined>;
} {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as never;
}

/** A boolean tool argument as the 'true'/'false' a query string carries. */
export function flag(b: boolean | undefined): 'true' | 'false' | undefined {
  return b === undefined ? undefined : b ? 'true' : 'false';
}

/** An ISO 8601 argument as epoch ms; `message` is the tool's refusal for one that is not a time. */
export function isoToMs(s: string, message = `"${s}" is not a time.`): number {
  const ms = Date.parse(s);
  if (Number.isNaN(ms)) throw new Error(message);
  return ms;
}

/** The image plus the viewport it was taken in, so coordinates stay unambiguous. */
export function screenshotResult(res: {
  data: string;
  mimeType: string;
  width: number;
  height: number;
}) {
  return {
    content: [
      { type: 'image' as const, data: res.data, mimeType: res.mimeType },
      { type: 'text' as const, text: `viewport ${res.width}x${res.height}` },
    ],
  };
}
