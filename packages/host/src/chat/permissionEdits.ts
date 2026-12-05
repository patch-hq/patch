import { unifiedDiff } from '../unifiedDiff.js';

/** A file-edit tool's path and a unified-diff-ish text for the surface; null when the args are not the tool's shape. */
export function computeEditInfo(
  tool: string,
  args: Record<string, unknown>,
): { filePath: string; proposedDiff: string } | null {
  if (tool === 'Edit' && typeof args['file_path'] === 'string') {
    const fp = args['file_path'] as string;
    const oldStr = typeof args['old_string'] === 'string' ? (args['old_string'] as string) : '';
    const newStr = typeof args['new_string'] === 'string' ? (args['new_string'] as string) : '';
    return {
      filePath: fp,
      proposedDiff: unifiedDiff(fp, oldStr, newStr),
    };
  }
  if (tool === 'Write' && typeof args['file_path'] === 'string') {
    const fp = args['file_path'] as string;
    const content = typeof args['content'] === 'string' ? (args['content'] as string) : '';
    return {
      filePath: fp,
      proposedDiff: unifiedDiff(fp, '', content),
    };
  }
  if (tool === 'NotebookEdit' && typeof args['notebook_path'] === 'string') {
    const fp = args['notebook_path'] as string;
    const oldStr = typeof args['old_source'] === 'string' ? (args['old_source'] as string) : '';
    const newStr = typeof args['new_source'] === 'string' ? (args['new_source'] as string) : '';
    return {
      filePath: fp,
      proposedDiff: unifiedDiff(fp, oldStr, newStr),
    };
  }
  return null;
}

export function resolveAbsForChat(root: string, fp: string): string {
  if (root.length === 0) return fp;
  if (fp.startsWith('/')) return fp;
  return root.endsWith('/') ? `${root}${fp}` : `${root}/${fp}`;
}

/**
 * Raised when a surface answers `approve_with_edits` with a payload the named
 * tool cannot take. NO FALLBACK: the caller denies the tool call and reports
 * this, rather than approving a call whose answer was silently dropped —
 * which for `AskUserQuestion` means the agent proceeding on an answer the user
 * never gave (spec/02 § Questions are not approvals).
 */
export class PermissionEditInvalidError extends Error {}

/**
 * The `updatedInput` an `approve_with_edits` produces for `tool`
 * (spec/03 § Answering with content). `editedNewString` is ONE string, and
 * where it lands is per-tool: the three file-edit tools take it as the new file
 * content, and `AskUserQuestion` takes it as the JSON-encoded answers the user
 * picked. Anything else has no argument for it to land in, which is an error,
 * not a pass-through.
 */
export function updatedInputForPermissionEdit(
  tool: string,
  args: Record<string, unknown>,
  edited: string,
): Record<string, unknown> {
  if (tool === 'Edit') return { ...args, new_string: edited };
  if (tool === 'Write') return { ...args, content: edited };
  if (tool === 'NotebookEdit') return { ...args, new_source: edited };
  if (tool === 'AskUserQuestion') return { ...args, answers: parseQuestionAnswers(edited) };
  throw new PermissionEditInvalidError(
    `approve_with_edits: tool '${tool}' has no editable argument to substitute into`,
  );
}

/**
 * The surface's JSON answers for an `AskUserQuestion`, validated to the shape
 * the tool's own `answers` argument declares: `{[questionText]: string}`, a
 * multi-select's labels already joined into that one string. Throws on anything
 * else — an unparseable or wrong-shaped answer must be visible, because the
 * failure it replaces (approving with `answers` absent) looks to the agent like
 * a question that was asked and answered with nothing.
 */
function parseQuestionAnswers(edited: string): Record<string, string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(edited);
  } catch (err) {
    throw new PermissionEditInvalidError(
      `AskUserQuestion answers are not valid JSON: ${(err as Error).message}`,
    );
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new PermissionEditInvalidError(
      'AskUserQuestion answers must be a JSON object of question text -> answer',
    );
  }
  const answers: Record<string, string> = {};
  for (const [question, answer] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof answer !== 'string' || answer.length === 0) {
      throw new PermissionEditInvalidError(
        `AskUserQuestion answer for ${JSON.stringify(question)} is not a non-empty string`,
      );
    }
    answers[question] = answer;
  }
  if (Object.keys(answers).length === 0) {
    throw new PermissionEditInvalidError('AskUserQuestion answers object is empty');
  }
  return answers;
}
