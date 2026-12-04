import { afterEach, describe, expect, it } from 'vitest';
import { installSecureInputGuard } from '../lib/secureInputGuard';

describe('secure input guard', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('moves focus through a text input when a focused password field is removed', async () => {
    const stop = installSecureInputGuard(document);
    const pw = document.createElement('input');
    pw.type = 'password';
    document.body.appendChild(pw);
    const seen: string[] = [];
    document.addEventListener(
      'focusin',
      (e) => seen.push((e.target as HTMLInputElement).type),
      true,
    );
    pw.focus();
    pw.remove();
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual(['password', 'text']);
    expect(document.querySelector('input')).toBeNull();
    stop();
  });

  it('leaves non-password fields alone', async () => {
    const stop = installSecureInputGuard(document);
    const t = document.createElement('input');
    document.body.appendChild(t);
    const seen: string[] = [];
    document.addEventListener(
      'focusin',
      (e) => seen.push((e.target as HTMLInputElement).type),
      true,
    );
    t.focus();
    t.remove();
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual(['text']);
    stop();
  });
});
