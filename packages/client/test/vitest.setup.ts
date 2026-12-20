import { beforeEach } from 'vitest';
import { device, toasts, wire } from './memory.js';

beforeEach(() => {
  device.reset();
  toasts.reset();
  wire.reset();
});
