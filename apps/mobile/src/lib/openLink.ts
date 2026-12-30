// Carries out what the link router decided (src/lib/linkRouter.ts). A refusal
// is shown, never dropped.

import * as Linking from 'expo-linking';
import { router, type Href } from 'expo-router';
import { errorCopy } from '@patch/wire';
import { confirm } from './dialogs';
import { routeLink, type LinkDecision } from './linkRouter';
import { closeViewers } from './openViewers';
import { useUiStore } from '../stores/uiStore';

/** Everything a decision can be except a screen, which each caller opens through its own navigator. */
export function carryOut(decision: Exclude<LinkDecision, { kind: 'screen' }>): void {
  switch (decision.kind) {
    case 'browser':
      void Linking.openURL(decision.url);
      return;
    case 'refused':
      useUiStore.getState().pushError(errorCopy.title('couldntOpen'), { detail: decision.reason });
  }
}

/** Open a link someone tapped. */
export function openLink(href: string): void {
  const decision = routeLink(href);
  if (decision.kind === 'screen') {
    closeViewers();
    router.navigate(decision.route as Href);
  } else carryOut(decision);
}

/**
 * Open a link nobody is known to have tapped: the one a push's own text names
 * (spec/09 § `### push`), or an address a page goes to. It is routed like any
 * other, but whoever wrote the push or the page chose it, so the person sees a
 * web address whole and says yes first.
 */
export function openUntappedLink(url: string): void {
  if (routeLink(url).kind !== 'browser') {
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
