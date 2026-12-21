/** What one goal check may use: the host counts the read tools; the SDK counts steps. */
export const JUDGE_LIMITS = {
  /** Bytes the three record tools may return in one check. */
  readBytes: 200 * 1024,
  /** Calls the three record tools may take in one check. */
  readCalls: 30,
  /** Steps one check may take, native tools included. */
  steps: 40,
} as const;

/** The built-in tools a judge chat has. */
export const JUDGE_NATIVE_TOOLS = ['Read', 'Grep', 'Glob'];
