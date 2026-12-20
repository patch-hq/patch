// A Pad as the server serves it (spec/14 § Pads).

export type PadDevice = 'desktop' | 'phone';

export interface PadView {
  id: string;
  name: string;
  app: string | null;
  chatId: string;
  device: PadDevice;
  createdAt: number;
  updatedAt: number;
  pending: number;
  /** A batch has been sent and the agent has not replied yet. */
  working: boolean;
  screens: {
    id: string;
    name: string;
    path: string;
    width?: number;
    pending: number;
    thumbUrl: string | null;
  }[];
  /** Why the Pad's screens could not be read (a bad pad.json), when they could not. */
  screensError: string | null;
  frameUrl: string;
  /** Read-only sharing; null while private. `url` is a path on this server. */
  share: { mode: 'link' | 'public'; url: string } | null;
  thumbUrl: string | null;
  thumbError: string | null;
}
