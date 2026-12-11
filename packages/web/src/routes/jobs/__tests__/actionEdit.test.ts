import { describe, expect, it } from 'vitest';
import type { JobAction } from '@patch/wire/jobs';
import { newDraft } from '../model/draft.js';
import {
  chatModeOf,
  setActionFields,
  withActionKind,
  withChatMode,
  withModel,
} from '../editor/actionEdit.js';
import { sourceOf, triggerForSource } from '../editor/webhookSources.js';

const where = { hostId: 'h2', folder: '/other' };
const spawn: JobAction = {
  type: 'spawn',
  hostId: 'h1',
  folder: '/work',
  prompt: 'go',
  skill: 'digest',
  model: 'm1',
  startHidden: true,
};
const draftOf = (action: JobAction) => newDraft({ action });

describe('setActionFields', () => {
  it('sets, removes on undefined, and leaves the rest alone', () => {
    expect(setActionFields(spawn, { prompt: 'new', skill: undefined })).toEqual({
      type: 'spawn',
      hostId: 'h1',
      folder: '/work',
      prompt: 'new',
      model: 'm1',
      startHidden: true,
    });
  });
});

describe('withChatMode', () => {
  it('moves between spawn and continue keeping everything the shapes share', () => {
    const same = withChatMode(draftOf(spawn), 'same', where, '').action;
    expect(same).toEqual({ ...spawn, type: 'continue' });
    expect(chatModeOf(same)).toBe('same');
    expect(withChatMode(draftOf(same), 'spawn', where, '').action).toEqual(spawn);
  });

  it('keys a chat per item, and drops the key and its share flag going back to spawn', () => {
    const item = withChatMode(draftOf(spawn), 'item', where, '{{payload.id}}').action;
    expect(item).toMatchObject({ type: 'continue', key: '{{payload.id}}' });
    expect(chatModeOf(item)).toBe('item');
    const keyed = { ...item, shareKey: true } as JobAction;
    const back = withChatMode(draftOf(keyed), 'spawn', where, '').action;
    expect(back).not.toHaveProperty('key');
    expect(back).not.toHaveProperty('shareKey');
  });

  it('sends to an existing chat with just the text, then places a new chat from the recipient', () => {
    const msg = withChatMode(draftOf(spawn), 'existing', where, '').action;
    expect(msg).toEqual({ type: 'message', chatId: '', prompt: 'go', skill: 'digest' });
    expect(withChatMode(draftOf(msg), 'spawn', where, '').action).toEqual({
      type: 'spawn',
      hostId: 'h2',
      folder: '/other',
      prompt: 'go',
      skill: 'digest',
    });
  });
});

describe('withActionKind', () => {
  it('becomes a script in the same folder, and a chat again with an empty prompt', () => {
    const script = withActionKind(draftOf(spawn), 'script', where).action;
    expect(script).toEqual({ type: 'script', hostId: 'h1', folder: '/work', command: '' });
    expect(withActionKind(draftOf(script), 'chat', where).action).toEqual({
      type: 'spawn',
      hostId: 'h1',
      folder: '/work',
      prompt: '',
    });
  });
});

describe('withModel', () => {
  it('stores no model for the job default', () => {
    expect(withModel(draftOf(spawn), '').action).not.toHaveProperty('model');
  });
  it('is a no-op for an action with no model of its own', () => {
    const msg = draftOf({ type: 'message', chatId: 'c', prompt: 'p' });
    expect(withModel(msg, 'm2')).toBe(msg);
  });
});

describe('webhook sources', () => {
  it('reads the source from the trigger', () => {
    expect(sourceOf({ type: 'webhook', scheme: 'todoist' })).toBe('todoist');
    expect(sourceOf({ type: 'webhook', scheme: 'bearer' })).toBe('homeassistant');
    expect(sourceOf({ type: 'webhook', scheme: 'hmac-sha256' })).toBe('other');
    expect(sourceOf({ type: 'tap', jobId: 'a' })).toBe('tap');
  });
  it('keeps the secret while the scheme needs one, and drops it for none', () => {
    const hook = { type: 'webhook', scheme: 'github', secret: 's' } as const;
    expect(triggerForSource('stripe', hook)).toEqual({
      type: 'webhook',
      scheme: 'stripe',
      secret: 's',
    });
    expect(triggerForSource('other', hook)).toEqual({ type: 'webhook', scheme: 'none' });
    expect(triggerForSource('tap', hook)).toEqual({ type: 'tap', jobId: '' });
  });
});
