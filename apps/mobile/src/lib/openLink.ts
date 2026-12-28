// Carries out what the link router decided (src/lib/linkRouter.ts). A refusal
// is shown, never dropped.

import * as Linking from 'expo-linking';
import { router, type Href } from 'expo-router';
import { errorCopy } from '@patch/wire';
import { bootstrap, teardown } from './bootstrap';
import { openCredentialLink } from './credentialLink';
import { confirm } from './dialogs';
import { routeLink, type LinkDecision } from './linkRouter';
import { confirmPairing } from './pairConfirm';
import { useUiStore } from '../stores/uiStore';

/** Start the app again on the credential a link just paired it with. */
function startOnNewPairing(): void {
  teardown();
  void bootstrap().catch((e: Error) =>
    useUiStore.getState().pushError(errorCopy.title('connectionSetupFailed'), { detail: e }),
  );
}

/** Everything a decision can be except a screen, which each caller opens through its own navigator. */
export function carryOut(decision: Exclude<LinkDecision, { kind: 'screen' }>): void {
  switch (decision.kind) {
    case 'browser':
      void Linking.openURL(decision.url);
      return;
    case 'pair':
      confirmPairing(
        decision.server === null ? null : { kind: 'direct', url: decision.server },
        () => void openCredentialLink(decision.link, startOnNewPairing),
      );
      return;
    case 'refused':
      useUiStore.getState().pushError(errorCopy.title('couldntOpen'), { detail: decision.reason });
  }
}

/** Open a link someone tapped. */
export function openLink(href: string): void {
  const decision = routeLink(href);
  if (decision.kind === 'screen') router.navigate(decision.route as Href);
  else carryOut(decision);
}

/**
 * Open the link a push's own text names (spec/09 § `### push`). One of Patch's
 * own is routed like any other link. Anything else — a web page, a download,
 * another app's URI — was chosen by whoever sent the push, as were the words
 * that let it through, so the person sees the whole link and says yes first.
 */
export function openPushLink(url: string): void {
  if (/^patch:/i.test(url)) {
    openLink(url);
    return;
  }
  void confirm('Open this link?', 'Open', url)
    .then(async (yes) => {
      if (yes) await Linking.openURL(url);
    })
    .catch((e: Error) =>
      useUiStore.getState().pushError(errorCopy.title('couldntOpen'), { detail: e }),
    );
}
