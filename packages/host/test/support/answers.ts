import type { SdkEnvelope } from '../../src/sdkBackend.js';

/** What a backend says when a small job's answer field is filled in. */
export const answers = (answer: string | null): SdkEnvelope[] => [
  { type: 'result', sessionId: 's', structured: { answer } },
];
