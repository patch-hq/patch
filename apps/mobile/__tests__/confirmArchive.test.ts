import { describe, it, expect, vi, beforeEach } from 'vitest';
import { confirmArchive } from '../src/lib/confirmArchive';
import { goalSetFixture } from './testUtils/goalSet';
import { __getLastAlert, __clearLastAlert } from './stubs/react-native';
import type { ChatRow } from '../src/stores/types';

const row = (over: Partial<ChatRow>): ChatRow =>
  ({ status: 'active', goalSet: null, ...over }) as ChatRow;

beforeEach(() => __clearLastAlert());

describe('confirmArchive', () => {
  it('archives at once when no goal is open', () => {
    const go = vi.fn();
    confirmArchive(row({}), go);
    confirmArchive(row({ goalSet: goalSetFixture({ phase: 'met' }) }), go);
    expect(go).toHaveBeenCalledTimes(2);
    expect(__getLastAlert()).toBeNull();
  });

  it('unarchiving never asks', () => {
    const go = vi.fn();
    confirmArchive(row({ status: 'archived', goalSet: goalSetFixture() }), go);
    expect(go).toHaveBeenCalledTimes(1);
  });

  it('warns that an open goal and its watches stop, and archives only once confirmed', () => {
    const go = vi.fn();
    confirmArchive(row({ goalSet: goalSetFixture() }), go);
    expect(go).not.toHaveBeenCalled();
    const alert = __getLastAlert()!;
    expect(alert.message).toBe('Archiving stops the goal and its watches.');
    alert.buttons?.find((b) => b.text === 'Cancel')?.onPress?.();
    expect(go).not.toHaveBeenCalled();
    alert.buttons?.find((b) => b.text === 'Archive')?.onPress?.();
    expect(go).toHaveBeenCalledTimes(1);
  });
});
