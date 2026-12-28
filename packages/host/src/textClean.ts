/** `text.slice(0, n)` that never ends on half of a surrogate pair. */
export function cutAt(text: string, n: number): string {
  const head = text.slice(0, n);
  const last = head.charCodeAt(head.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? head.slice(0, -1) : head;
}
