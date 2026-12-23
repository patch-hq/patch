// The `host.host` fields every host states (spec/03 § host.host); a test host adds the rest.
import type { ClaudeMcpEntry } from '@patch/wire';
export const HOST_REQUIRED = {
  questionExpiry: true,
  questionExpirySeconds: 60,
  harnessMemoryEnabled: true,
  claudeMcp: [] as ClaudeMcpEntry[],
  keepAwakeOnAc: false,
  mcpTools: {},
  voiceUsage: {
    monthUsd: 0,
    monthCalls: 0,
    allUsd: 0,
    allCalls: 0,
    monthTokens: 0,
    allTokens: 0,
    monthSubscriptionTokens: 0,
    allSubscriptionTokens: 0,
    monthCredits: 0,
    allCredits: 0,
  },
};
