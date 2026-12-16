import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = {
  setEnabled: vi.fn(),
  setCall: vi.fn(),
  write: vi.fn(),
  status: vi.fn(),
  exportSince: vi.fn(),
};
const upload = vi.fn();
const readAsStringAsync = vi.fn();
vi.mock('../src/api/rest', () => ({ api: { deviceLogUpload: upload } }));
vi.mock('expo-file-system/legacy', () => ({ readAsStringAsync }));
vi.mock('../src/lib/nativeModule', () => ({ requireNative: () => native }));

const load = async () => {
  vi.resetModules();
  return import('../src/lib/devLog');
};

beforeEach(() => vi.clearAllMocks());

describe('developer log', () => {
  it('writes nothing while the account switch is off', async () => {
    const { devLog, traceCall } = await load();
    devLog('call', 'dial');
    traceCall('c1', 'k1');
    expect(native.write).not.toHaveBeenCalled();
    expect(native.setCall).not.toHaveBeenCalled();
  });

  it('writes each line with its area and fields once the switch is on', async () => {
    const { devLog, applyDeveloperLogging } = await load();
    applyDeveloperLogging(true);
    devLog('link', 'socket closed', { code: 1006 }, 'warn');
    expect(native.setEnabled).toHaveBeenCalledWith(true);
    expect(native.write).toHaveBeenCalledWith('warn', 'link', 'socket closed', '{"code":1006}');
  });

  it('tells the native logger only when the switch changes', async () => {
    const { applyDeveloperLogging } = await load();
    applyDeveloperLogging(false);
    applyDeveloperLogging(true);
    applyDeveloperLogging(true);
    applyDeveloperLogging(false);
    expect(native.setEnabled.mock.calls).toEqual([[true], [false]]);
  });

  it('puts the traced call on the native lines', async () => {
    const { traceCall, applyDeveloperLogging } = await load();
    applyDeveloperLogging(true);
    traceCall('chat1', 'call1');
    expect(native.setCall).toHaveBeenCalledWith('chat1', 'call1');
  });

  it('answers a pull with the exported file', async () => {
    const { answerDeviceLogRequest } = await load();
    native.exportSince.mockResolvedValue({ path: '/cache/dev-log-export.jsonl', lines: 2 });
    readAsStringAsync.mockResolvedValue('{"t":1}\n{"t":2}\n');
    await answerDeviceLogRequest('req1', 5000);
    expect(native.exportSince).toHaveBeenCalledWith(5000);
    expect(readAsStringAsync).toHaveBeenCalledWith('file:///cache/dev-log-export.jsonl');
    expect(upload).toHaveBeenCalledWith('req1', { content: '{"t":1}\n{"t":2}\n' });
  });

  it('answers a pull it cannot serve with the reason', async () => {
    const { answerDeviceLogRequest } = await load();
    native.exportSince.mockRejectedValue(new Error('disk full'));
    await answerDeviceLogRequest('req2', 0);
    expect(upload).toHaveBeenCalledWith('req2', { error: 'disk full' });
  });
});
