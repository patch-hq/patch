/** Whether `text` is a draft: empty and whitespace-only text is not, so typing and deleting again leaves nothing stored, restored or listed. */
export function hasDraftText(text: string): boolean {
  return text.trim() !== '';
}
