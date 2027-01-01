import { cardOf, levelsOf, type AccessCard, type Use } from '@patch/wire/access';

const NONE = { chat: () => undefined, computer: () => undefined, account: () => undefined };

/** The card a request of Patch's own is drawn as, and the levels it is offered at. */
export const cardFor = (use: Use): AccessCard => cardOf([use], NONE);
export const levelsFor = (use: Use) => levelsOf([use], { restricted: false, job: false });

export const stopUse: Use = { request: 'computer.stop', subject: { computer: 'd1' } };
/** "Stop Patch on a computer". */
export const stopCard: AccessCard = cardFor(stopUse);
