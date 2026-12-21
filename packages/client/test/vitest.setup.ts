import { beforeEach } from 'vitest';
import { attachments, device, dictating, draftFiles, toasts, wire } from './memory.js';

beforeEach(() => {
  device.reset();
  toasts.reset();
  wire.reset();
  draftFiles.reset();
  dictating.clear();
  attachments.useComposerAttachmentStore.getState()._reset();
});
