import { agentAccessFromSensitiveActions } from '@patch/wire/access';

/** The settings body that sets every Patch group to what the old mode meant. */
export const accessBody = (mode: 'off' | 'ask' | 'always') => ({
  agentAccess: agentAccessFromSensitiveActions(mode),
});

/** The settings body that sets all four groups alike, for a test that is not about which group a request is in. */
export const accessAll = (mode: 'off' | 'ask' | 'always') => {
  const setting = { off: 'off', ask: 'ask', always: 'allow' }[mode] as 'off' | 'ask' | 'allow';
  return { agentAccess: { patch: setting, accounts: setting, browser: setting, devices: setting } };
};
