/** `3 turns`, `1 turn`, `10 minutes`. */
export function describeEvery(e: { unit: 'turns' | 'minutes'; n: number }): string {
  const unit = e.unit === 'turns' ? 'turn' : 'minute';
  return e.n === 1 ? `1 ${unit}` : `${e.n} ${unit}s`;
}

/** Humanise a token count: `842`, `8.2k`, `1.4M`. */
export function formatTokenCount(n: number): string {
  if (n < 1000) return `${n}`;
  // 999_999 rounds to "1000.0" at one decimal: that is a million, not "1000k".
  if (Number((n / 1000).toFixed(1)) < 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
}
