import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SILERO_VAD_MODEL } from '@patch/wire/silero-vad';
import { SMART_TURN_MODEL } from '@patch/wire/smart-turn';
import { build } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

let home: string;
let data: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'patch-models-'));
  data = mkdtempSync(join(tmpdir(), 'patch-models-data-'));
  mkdirSync(join(home, 'models'), { recursive: true });
  writeFileSync(join(home, 'index.html'), '<!doctype html><html></html>');
  writeFileSync(join(home, 'models', 'silero_vad.onnx'), 'vad bytes');
  writeFileSync(join(home, 'models', 'smart_turn.onnx'), 'turn bytes');
  writeFileSync(join(home, 'models', 'other.onnx'), 'not a speech model');
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(data, { recursive: true, force: true });
});

describe('the speech models over the API', () => {
  it('serves each model at its API path, the same bytes as under /app', async () => {
    const app = await build({
      logger: false,
      registry: Registry.load(data),
      hostLink: new InProcessHostLink(),
      webDistDir: home,
    });
    try {
      for (const model of [SILERO_VAD_MODEL, SMART_TURN_MODEL]) {
        const viaApi = await app.inject({ method: 'GET', url: model.apiPath });
        const viaApp = await app.inject({ method: 'GET', url: model.path });
        expect(viaApi.statusCode).toBe(200);
        expect(viaApi.body).toBe(viaApp.body);
      }
    } finally {
      await app.close();
    }
  });

  it('serves nothing else from the models folder, and 404s a missing model', async () => {
    rmSync(join(home, 'models', 'smart_turn.onnx'));
    const app = await build({
      logger: false,
      registry: Registry.load(data),
      hostLink: new InProcessHostLink(),
      webDistDir: home,
    });
    try {
      expect((await app.inject({ method: 'GET', url: '/api/models/other.onnx' })).statusCode).toBe(
        404,
      );
      expect((await app.inject({ method: 'GET', url: SMART_TURN_MODEL.apiPath })).statusCode).toBe(
        404,
      );
    } finally {
      await app.close();
    }
  });
});
