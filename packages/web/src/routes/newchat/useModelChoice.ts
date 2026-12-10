import { useEffect, useMemo, useRef, useState } from 'react';
import { backendIdForModel, errorCopy, lockableAccounts, providerForModel } from '@patch/wire';
import { creditDefaultAccountId, modelSpent, useCredit } from '../../lib/credit.js';
import { loadModels, useModelCatalog } from '../../lib/models.js';
import { useDraftStore } from '../../stores/draftStore.js';
import {
  anyProviderConnected,
  providerConnectedForModel,
  usePreferencesStore,
} from '../../stores/preferencesStore.js';
import { hostAccount, hostDefaultModel, usePresenceStore } from '../../stores/presenceStore.js';
import { useUiStore } from '../../stores/uiStore.js';

// How many models the Model row offers as chips (spec/14 §8): the account
// default first, then the head of the catalogue. Same count as the projects.
const QUICK_MODEL_COUNT = 4;

/**
 * Which model and account the new chat starts on. `null` model is the default:
 * the spawn omits `model` and the host resolves the account's default, so the
 * surface holds no default model id of its own.
 */
export function useModelChoice({
  draftId,
  pickerHostId,
}: {
  draftId: string;
  pickerHostId: string | null;
}) {
  const updateDraft = useDraftStore((s) => s.update);
  const draftModel = useDraftStore((s) => s.drafts[draftId]?.model);
  const pushError = useUiStore((s) => s.pushError);
  const [model, setModel] = useState<string | null>(draftModel ?? null);
  const [preferredAccountId, setPreferredAccountId] = useState<string | null>(null);
  useEffect(() => {
    updateDraft(draftId, model === null ? { model: undefined } : { model });
  }, [model, draftId, updateDraft]);
  // Can this host actually run a chat? Everything on this screen depends on
  // it, so it is answered ONCE here rather than discovered control by control.
  // `null` = not reported yet; only a definite `connected: false` blocks, so a
  // slow first report does not flash a wall of red on every load.
  const hostHasCreditSource = usePreferencesStore((s) => anyProviderConnected(s.shared)) === true;
  const noAI = usePreferencesStore((s) => anyProviderConnected(s.shared)) === false;
  const signedOut =
    usePreferencesStore((s) =>
      providerConnectedForModel(
        s.shared,
        model ?? hostDefaultModel(usePresenceStore.getState().hosts, pickerHostId),
      ),
    ) === false;
  const chosenAccount = usePresenceStore((s) =>
    hostAccount(
      s.hosts,
      pickerHostId,
      backendIdForModel(model ?? hostDefaultModel(s.hosts, pickerHostId)),
    ),
  );
  // The catalogue is per HOST, so it loads once the host is known and
  // RELOADS when it changes — showing one host's models while a chat is
  // about to be pinned to another is how the wrong model gets sent.
  useEffect(() => {
    void loadModels(pickerHostId);
  }, [pickerHostId]);
  // What an omitted `model` resolves to on that host — the ACCOUNT's default
  // model, which the host reports as `host.host.defaultModel` and the server
  // mirrors down. `null` until it has reached that host, in which case a spawn
  // there naming no model is an error the host raises.
  const hostModel = usePresenceStore((s) => hostDefaultModel(s.hosts, pickerHostId));
  // The model this chat will actually run on: the explicit choice if there is
  // one, else the account default (which is what omitting `model` selects).
  const effectiveModel = model ?? hostModel;
  // The accounts a chat on this model could start on: the shared Claude or
  // ChatGPT list, whichever backend the model runs on. A Bedrock account runs
  // only on its own host, so it is offered only when that host is chosen.
  const sharedSecrets = usePreferencesStore((st) => st.shared?.secrets);
  const preferableAccounts = useMemo(() => {
    return lockableAccounts(sharedSecrets, effectiveModel, pickerHostId).filter((a) => a.connected);
  }, [sharedSecrets, effectiveModel, pickerHostId]);
  // Default to an account that is in credit: when one of the model's accounts
  // is spent and another is not, the chat is pinned to the one that is not
  // until the user chooses, so it never starts on a spent one. Auto stays one click
  // away, and a choice the user made is never overridden.
  const credit = useCredit(pickerHostId, preferredAccountId);
  const accountTouched = useRef(false);
  const effectiveProvider = providerForModel(effectiveModel);
  const defaultAccountId = creditDefaultAccountId(credit.rows, effectiveProvider);
  useEffect(() => {
    if (accountTouched.current) return;
    if (!preferableAccounts.some((a) => a.id === defaultAccountId)) return;
    setPreferredAccountId(defaultAccountId);
  }, [defaultAccountId, preferableAccounts]);
  function chooseAccount(id: string | null): void {
    accountTouched.current = true;
    setPreferredAccountId(id);
  }
  // A preference for the other backend's account means nothing; drop it.
  useEffect(() => {
    if (
      preferredAccountId !== null &&
      !preferableAccounts.some((a) => a.id === preferredAccountId)
    ) {
      setPreferredAccountId(null);
    }
  }, [preferableAccounts, preferredAccountId]);
  // The account the chat will draw on: the one picked, else the host's active one.
  const usedAccountId = preferredAccountId ?? chosenAccount?.activeAccountId ?? null;
  // The models offered as chips in the Model row (spec/14 §8): the account
  // default first — marked as such — then the head of the catalogue
  // (newest-first), in the catalogue's own order. Fixed, like the projects:
  // this used to follow the models recent chats ran on, and reshuffled with
  // them. Drawn from the SAME catalogue the pop-up lists — a shortcut into it,
  // never a second source — so a retired model is offered nowhere.
  const modelCatalog = useModelCatalog();
  const catalogModels = modelCatalog.models;
  const quickModels = useMemo(() => {
    const ids = catalogModels.map((m) => m.id);
    const out: string[] = hostModel !== null && ids.includes(hostModel) ? [hostModel] : [];
    for (const id of ids) {
      if (out.length === QUICK_MODEL_COUNT) break;
      if (!out.includes(id)) out.push(id);
    }
    return out;
  }, [catalogModels, hostModel]);
  // The account default's provider may be spent while another still has
  // credit. Until the user picks a model, start on the first catalogue model
  // whose provider has usage left rather than on one that cannot run.
  useEffect(() => {
    if (model !== null || hostModel === null || catalogModels.length === 0) return;
    if (!modelSpent(hostModel, credit.rows, credit.apiKeyProviders)) return;
    const next = catalogModels.find((m) => !modelSpent(m.id, credit.rows, credit.apiKeyProviders));
    if (next) setModel(next.id);
  }, [model, hostModel, catalogModels, credit]);

  const accountDefaultModel = usePreferencesStore((st) => st.preferences.defaultModel);
  const updatePreferences = usePreferencesStore((st) => st.update);
  function makeDefaultModel(): void {
    if (effectiveModel === null) return;
    void updatePreferences({ defaultModel: effectiveModel }).catch((err: Error) =>
      pushError(errorCopy.title('settingsNotSaved'), { detail: err.message }),
    );
  }

  return {
    model,
    chooseModel: setModel,
    preferredAccountId,
    chooseAccount,
    hostHasCreditSource,
    noAI,
    signedOut,
    hostModel,
    effectiveModel,
    preferableAccounts,
    credit,
    usedAccountId,
    catalogModels,
    quickModels,
    accountDefaultModel,
    makeDefaultModel,
  };
}

export type ModelChoice = ReturnType<typeof useModelChoice>;
