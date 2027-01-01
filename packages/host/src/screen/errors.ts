// What a screen call fails with, and what the agent should do about it (spec/06 § Screen tools).
// Each message is read by the agent, so it says what happened and what to do next.

export class ScreenDisabledError extends Error {
  readonly code = 'screen_disabled' as const;
  constructor() {
    super(
      'Screen control is Disabled on this computer. The user can change it in Settings → Computer use; do not try to get round it.',
    );
    this.name = 'ScreenDisabledError';
  }
}

export class ScreenDeniedError extends Error {
  readonly code = 'screen_denied' as const;
  constructor(message?: string) {
    super(
      message ??
        'The user denied screen control for this chat. Do not retry; ask them first if you still need it.',
    );
    this.name = 'ScreenDeniedError';
  }
}

export class ScreenStoppedError extends Error {
  readonly code = 'screen_stopped' as const;
  constructor() {
    super(
      'The user pressed Stop, so this chat has no screen control. Every patch_screen_* call fails until the user next sends you a message. Do not retry or look for a way round it; tell the user if you still need the screen.',
    );
    this.name = 'ScreenStoppedError';
  }
}

export class ScreenUserDrivingError extends Error {
  readonly code = 'user_was_driving' as const;
  constructor() {
    super(
      'A person pressed Take over, so this call did not go ahead. They have control now and your next patch_screen_* calls wait until they hand back. When they do, call patch_screen_look or patch_screen_screenshot first: what is on screen may have changed, so refs and coordinates from before are out of date.',
    );
    this.name = 'ScreenUserDrivingError';
  }
}

export class ScreenStillDrivingError extends Error {
  readonly code = 'user_driving' as const;
  constructor() {
    super(
      'A person pressed Take over and has not handed back in the 4 minutes this call waited. Tell the user you are waiting for them to hand back, and end your turn; do not keep calling patch_screen_*.',
    );
    this.name = 'ScreenStillDrivingError';
  }
}

export class ScreenCardWaitingError extends Error {
  readonly code = 'screen_card_waiting' as const;
  /** `waitsFor`: the chat the card is on, by name, and the request it is for. */
  constructor(waitsFor: { chat: string; request: string }) {
    super(
      `Not run: an approval card on this computer is waiting for the person's answer (${waitsFor.request}, in "${waitsFor.chat}"), and nothing may be pressed or typed on its screen until it is answered. Nobody was asked about this request. You can still read the screen. Carry on with what does not need it, and try again once the card is answered.`,
    );
    this.name = 'ScreenCardWaitingError';
  }
}

export class ScreenBusyError extends Error {
  readonly code = 'screen_busy' as const;
  constructor(chatName: string) {
    super(
      `${chatName} has had this computer's screen for the 10 minutes this call waited. Do other work or end your turn, and try the screen again later.`,
    );
    this.name = 'ScreenBusyError';
  }
}

/** A call dropped because its chat came to rest; nobody is left to read it. */
export class ScreenReleasedError extends Error {
  readonly code = 'screen_released' as const;
  constructor() {
    super('This chat came to rest, so its waiting screen call was dropped.');
    this.name = 'ScreenReleasedError';
  }
}
