import { expect, it, vi } from 'vitest';
import { DrawingQueue } from '../src/pads/pictures.js';

vi.mock('playwright', () => ({
  chromium: {
    executablePath: () => '/nowhere/chromium',
    launch: () => Promise.reject(new Error('the browser did not open')),
  },
}));

it('tells the drawing that the browser did not open, and nobody else', async () => {
  const queue = new DrawingQueue();
  const told: string[] = [];
  const drawn = queue.add(async (open) => {
    await open().catch((err: Error) => told.push(err.message));
  });
  await expect(drawn).resolves.toBeUndefined();
  await expect(queue.close()).resolves.toBeUndefined();
  expect(told).toEqual(['the browser did not open']);
});
