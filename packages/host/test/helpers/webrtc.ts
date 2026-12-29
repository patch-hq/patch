import { createSocket } from 'node:dgram';
import type { AddressInfo } from 'node:net';
import type { BrowserManager } from '../../src/browser.js';

/** How many packets a page in the tab gets to a port of this computer by naming it as a WebRTC server. */
export async function webrtcPackets(m: BrowserManager, tabId: string): Promise<number> {
  const socket = createSocket('udp4');
  let heard = 0;
  socket.on('message', () => (heard += 1));
  await new Promise<void>((r) => socket.bind(0, '127.0.0.1', r));
  const { port } = socket.address() as AddressInfo;
  await m.evaluate(
    tabId,
    `(async () => {
      const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${port}' }] });
      pc.createDataChannel('x');
      await pc.setLocalDescription(await pc.createOffer());
      await new Promise((r) => setTimeout(r, 2000));
      pc.close();
    })()`,
  );
  await new Promise<void>((r) => socket.close(() => r()));
  return heard;
}
