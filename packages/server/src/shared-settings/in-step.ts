import {
  SharedSettings,
  limitBehaviourFromAutoResume,
  managerWakeFromSweep,
  sweepFieldsForManagerWake,
} from '@patch/wire';

/**
 * Keep the retired `autoResumeRateLimit` in step with `limitBehaviour`
 * (spec/10 § When an account hits a limit). A write of the new setting sets the
 * old one for hosts and surfaces that still read it; a write of ONLY the old
 * one, from a client older than the new setting, is read as the behaviour it
 * meant. A write naming both is taken at `limitBehaviour`'s word.
 */
export function limitBehaviourInStep<T extends Partial<SharedSettings>>(patch: T): T {
  if (patch.limitBehaviour !== undefined) {
    return { ...patch, autoResumeRateLimit: patch.limitBehaviour !== 'switch_provider' };
  }
  if (patch.autoResumeRateLimit !== undefined) {
    return { ...patch, limitBehaviour: limitBehaviourFromAutoResume(patch.autoResumeRateLimit) };
  }
  return patch;
}

/**
 * `managerWake` and the retired sweep pair kept in step (spec/06 § Finished
 * chats): a write of either side gains the other, so an older host or
 * surface still reads and writes what it knows.
 */
export function managerWakeInStep<T extends Partial<SharedSettings>>(
  patch: T,
  current: Pick<
    SharedSettings,
    'managerWake' | 'managerWakeIntervalMinutes' | 'sweepEnabled' | 'sweepIntervalMinutes'
  >,
): T {
  if (patch.managerWake !== undefined || patch.managerWakeIntervalMinutes !== undefined) {
    return {
      ...patch,
      ...sweepFieldsForManagerWake(
        patch.managerWake ?? current.managerWake,
        patch.managerWakeIntervalMinutes ?? current.managerWakeIntervalMinutes,
      ),
    };
  }
  if (patch.sweepEnabled !== undefined || patch.sweepIntervalMinutes !== undefined) {
    return {
      ...patch,
      ...managerWakeFromSweep(
        patch.sweepEnabled ?? current.sweepEnabled,
        patch.sweepIntervalMinutes ?? current.sweepIntervalMinutes,
      ),
    };
  }
  return patch;
}
