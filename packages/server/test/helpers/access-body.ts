import { agentAccessFromSensitiveActions } from '@patch/wire/access';

/** The settings body that sets every Patch group to what the old mode meant. */
export const accessBody = (mode: 'off' | 'ask' | 'always') => ({
  agentAccess: agentAccessFromSensitiveActions(mode),
});
