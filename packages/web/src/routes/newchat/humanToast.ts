import { STEP_LABEL, type HumanError } from '@patch/wire';
import { openRef } from '../../lib/open.js';
import type { PushErrorOptions } from '../../stores/uiStore.js';

/** A coded failure as a toast: the raw code + message as detail, the next step as its action. */
export function humanToast(human: HumanError): PushErrorOptions {
  return {
    detail: human.detail,
    ...(human.step === 'settings'
      ? {
          action: {
            label: STEP_LABEL.settings,
            run: () => openRef({ kind: 'settings', page: 'hosts' }),
          },
        }
      : {}),
  };
}
