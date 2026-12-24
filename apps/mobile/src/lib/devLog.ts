// The phone's developer log (spec/21 § Developer logging): one JSON line per
// event in rolling files written by the native PatchLog, beside the native
// services' own lines. Off unless the account's `developerLogging` setting is
// on, which is only ever set from the CLI. Never holds message text or names.

import * as FileSystem from 'expo-file-system/legacy';
import { api } from '../api/rest';
import { requireNative } from './nativeModule';

interface PatchLogNative {
  setEnabled(on: boolean): void;
  setCall(chatId: string | null, callId: string | null): void;
  write(level: string, tag: string, msg: string, fieldsJson: string | null): void;
  status(): Promise<{ enabled: boolean; lastError: string | null }>;
  exportSince(sinceMs: number): Promise<{ path: string; lines: number }>;
}

type Level = 'debug' | 'info' | 'warn' | 'error';
type Area = 'voice' | 'call' | 'dictation' | 'link' | 'update' | 'nav' | 'stall';

const native = () => requireNative<PatchLogNative>('PatchLog');

let enabled = false;

/** Follow the account's switch. Called with every `settings.changed`, which the server also sends on connect. */
export function applyDeveloperLogging(on: boolean): void {
  if (on === enabled) return;
  native().setEnabled(on);
  enabled = on;
}

/** The call being traced: its chat and call ids go on every line until it ends. */
export function traceCall(chatId: string | null, callId: string | null): void {
  if (enabled) native().setCall(chatId, callId);
}

export function devLog(
  area: Area,
  msg: string,
  fields?: Record<string, unknown>,
  level: Level = 'info',
): void {
  if (!enabled) return;
  native().write(level, area, msg, fields ? JSON.stringify(fields) : null);
}

/** Whether the log is on and the last write that failed, for Settings to say so. */
export function devLogStatus(): Promise<{ enabled: boolean; lastError: string | null }> {
  return native().status();
}

/** The lines since `sinceMs` as a file on the phone, for `patch logs pull`. */
export function exportDevLog(sinceMs: number): Promise<{ path: string; lines: number }> {
  return native().exportSince(sinceMs);
}

/** Answer the server's `device.log_request`: upload the log since `sinceMs`, or say why it could not be. */
export async function answerDeviceLogRequest(requestId: string, sinceMs: number): Promise<void> {
  try {
    const { path } = await exportDevLog(sinceMs);
    const content = await FileSystem.readAsStringAsync(`file://${path}`);
    await api.deviceLogUpload(requestId, { content });
  } catch (e) {
    await api.deviceLogUpload(requestId, { error: (e as Error).message });
  }
}
