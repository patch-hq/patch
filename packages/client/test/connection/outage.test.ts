import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DISCONNECT_GRACE_MS,
  registerOutage,
  SERVER_LOST_MS,
} from '../../src/connection/outage.js';
import { useOutageStore } from '../../src/stores/outageStore.js';
import { FakeSocket } from '../../src/testing/fakeSocket.js';
import { harness, setActive, type Harness } from './support.js';

let h: Harness;
const shown = (): boolean => useOutageStore.getState().outageVisible;
const lost = (): boolean => useOutageStore.getState().serverLost;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  useOutageStore.setState({ outageVisible: false, serverLost: false });
  h = harness();
  registerOutage(h.conn);
  h.greeted();
});
afterEach(() => {
  h.conn.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('outage grace: the banner only for a real foreground outage', () => {
  it('a foreground drop shows the banner only once the grace has passed', () => {
    FakeSocket.last.drop();
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS - 1);
    expect(shown()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(shown()).toBe(true);
  });

  it('a foreground notice while the grace runs does not restart it', () => {
    FakeSocket.last.drop();
    vi.advanceTimersByTime(1000);
    setActive(h, true);
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS - 1000);
    expect(shown()).toBe(true);
  });

  it('a foreground notice after the banner is up leaves it up', () => {
    FakeSocket.last.drop();
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
    setActive(h, true);
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
    expect(shown()).toBe(true);
  });

  it('a reconnect inside the grace shows no banner', () => {
    FakeSocket.last.drop();
    vi.advanceTimersByTime(1000);
    FakeSocket.last.open();
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS * 2);
    expect(shown()).toBe(false);
  });

  it('a drop while backgrounded never raises it', () => {
    setActive(h, false);
    FakeSocket.last.drop();
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS * 20);
    expect(shown()).toBe(false);
  });

  it('coming to the foreground mid-outage arms the grace afresh', () => {
    setActive(h, false);
    FakeSocket.last.drop();
    setActive(h, true);
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
    expect(shown()).toBe(true);
  });

  it('backgrounding clears a showing banner', () => {
    FakeSocket.last.drop();
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS);
    setActive(h, false);
    expect(shown()).toBe(false);
  });

  it('a minute of outage calls the server lost; a reconnect clears both', () => {
    FakeSocket.last.drop();
    vi.advanceTimersByTime(SERVER_LOST_MS - 1);
    expect(lost()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(lost()).toBe(true);
    FakeSocket.last.open();
    expect(shown()).toBe(false);
    expect(lost()).toBe(false);
  });

  it('closing the connection cancels a pending grace', () => {
    FakeSocket.last.drop();
    h.conn.close();
    vi.advanceTimersByTime(DISCONNECT_GRACE_MS * 2);
    expect(shown()).toBe(false);
  });
});
