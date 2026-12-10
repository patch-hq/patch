/** The right form of a counted noun: `plural(1, 'chat')` is "chat", `plural(2, 'chat')` is "chats". */
export function plural(n: number, one: string, many: string = `${one}s`): string {
  return n === 1 ? one : many;
}

/** A count with its noun: `count(1, 'chat')` is "1 chat", `count(3, 'person', 'people')` is "3 people". */
export function count(n: number, one: string, many?: string): string {
  return `${n} ${plural(n, one, many)}`;
}
