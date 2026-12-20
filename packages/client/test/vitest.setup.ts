import { beforeEach } from 'vitest';
import { device } from './memory.js';

beforeEach(() => device.reset());
