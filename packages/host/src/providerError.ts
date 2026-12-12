import type { ChatErrorCode, ProviderError } from '@patch/wire';

/** A failed turn's error as the chat records and shows it. */
export interface TurnError {
  code: ChatErrorCode;
  message: string;
  provider?: ProviderError;
  /** Host-only, never recorded: the failure matched no named cause (`decideFailure`), so it is to be found and named. */
  unclassified?: true;
}

/** The structured body Claude Code appends to its "API Error: <status> {...}" text. */
const API_ERROR = /^API Error:\s*(\d{3})\s*(\{.*\})\s*$/s;

/**
 * The provider's error as it stated it: `text` is verbatim, and `status` and
 * `type` are read only from the structured body the provider sent.
 */
export function providerErrorOf(name: string, text: string): ProviderError {
  const stated = API_ERROR.exec(text);
  if (!stated) return { name, text };
  let type: unknown;
  try {
    type = (JSON.parse(stated[2]!) as { error?: { type?: unknown } }).error?.type;
  } catch {
    return { name, status: Number(stated[1]), text };
  }
  return {
    name,
    status: Number(stated[1]),
    ...(typeof type === 'string' ? { type } : {}),
    text,
  };
}
