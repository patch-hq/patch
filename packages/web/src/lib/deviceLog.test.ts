import { afterEach, describe, expect, it, vi } from 'vitest';

const { upload, bridge } = vi.hoisted(() => ({ upload: vi.fn(), bridge: vi.fn() }));
vi.mock('../api/rest.js', () => ({ api: { deviceLogUpload: upload } }));
vi.mock('./desktopBridge.js', () => ({ getDesktopBridge: bridge }));

// The setup file already loads the REST client; load the module under test again, against the mocks.
const load = async () => {
  vi.resetModules();
  return (await import('./deviceLog.js')).answerDeviceLogRequest;
};

afterEach(() => vi.clearAllMocks());

describe('answering a log pull', () => {
  it('uploads the desktop log since the time asked', async () => {
    const readUiLog = vi.fn().mockResolvedValue('line\n');
    bridge.mockReturnValue({ readUiLog });
    await (
      await load()
    )('r1', 7);
    expect(readUiLog).toHaveBeenCalledWith(7);
    expect(upload).toHaveBeenCalledWith('r1', { content: 'line\n' });
  });

  it('says a browser keeps no log rather than uploading nothing', async () => {
    bridge.mockReturnValue(undefined);
    await (
      await load()
    )('r2', 0);
    expect(upload).toHaveBeenCalledWith('r2', { error: 'this browser keeps no developer log' });
  });
});
