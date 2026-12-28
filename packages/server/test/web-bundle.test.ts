// GET /api/web-bundle: the served web UI as one complete, verifiable set
// (spec/11 § Desktop web bundle).
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MIN_SURFACE_PROTOCOL, WIRE_PROTOCOL_VERSION } from '@patch/wire';
import { SILERO_VAD_MODEL } from '@patch/wire/silero-vad';
import { SMART_TURN_MODEL } from '@patch/wire/smart-turn';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { build } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

let web: string;
let data: string;
beforeEach(() => {
  web = mkdtempSync(join(tmpdir(), 'patch-wb-web-'));
  data = mkdtempSync(join(tmpdir(), 'patch-wb-data-'));
  mkdirSync(join(web, 'assets'));
  writeFileSync(
    join(web, 'index.html'),
    '<!doctype html><script type="module" src="/app/assets/index-AAA111.js"></script>',
  );
  writeFileSync(join(web, 'assets', 'index-AAA111.js'), 'console.log("index")');
  writeFileSync(join(web, 'assets', 'SettingsRoute-X.js'), 'console.log("settings")');
});
afterEach(() => {
  rmSync(web, { recursive: true, force: true });
  rmSync(data, { recursive: true, force: true });
});

const serve = () =>
  build({
    logger: false,
    registry: Registry.load(data),
    hostLink: new InProcessHostLink(),
    webDistDir: web,
  });

describe('/api/web-bundle', () => {
  it('lists every served file with its size and sha256, and the protocols', async () => {
    writeFileSync(
      join(web, 'version.json'),
      JSON.stringify({ version: '1.1.3552', gitSha: 'abc1234', builtAt: '2026-12-12T00:00:00Z' }),
    );
    const app = await serve();
    try {
      const res = await app.inject({ method: 'GET', url: '/api/web-bundle' });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.version).toBe('1.1.3552');
      expect(body.protocol).toBe(WIRE_PROTOCOL_VERSION);
      expect(body.minSurfaceProtocol).toBe(MIN_SURFACE_PROTOCOL);
      expect(typeof body.autoUpdate).toBe('boolean');
      const paths = body.files.map((f: { path: string }) => f.path);
      expect(paths).toEqual([
        'assets/SettingsRoute-X.js',
        'assets/index-AAA111.js',
        'index.html',
        'version.json',
      ]);
      const settings = body.files.find((f: { path: string }) =>
        f.path.endsWith('SettingsRoute-X.js'),
      );
      expect(settings.size).toBe('console.log("settings")'.length);
      expect(settings.sha256).toBe(
        createHash('sha256').update('console.log("settings")').digest('hex'),
      );
    } finally {
      await app.close();
    }
  });

  it('offers nothing for a web build that carries no version stamp', async () => {
    const app = await serve();
    try {
      const res = await app.inject({ method: 'GET', url: '/api/web-bundle' });
      expect(res.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});

describe('the speech models over the API', () => {
  beforeEach(() => {
    mkdirSync(join(web, 'models'));
    writeFileSync(join(web, 'models', 'silero_vad.onnx'), 'vad bytes');
    writeFileSync(join(web, 'models', 'smart_turn.onnx'), 'turn bytes');
    writeFileSync(join(web, 'models', 'other.onnx'), 'not a speech model');
  });

  it('serves each model at its API path, the same bytes as under /app', async () => {
    const app = await serve();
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
    rmSync(join(web, 'models', 'smart_turn.onnx'));
    const app = await serve();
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
