import {
  hostAccount,
  hostDefaultModel,
  usePresenceStore,
  useNewChatDraftStore,
  anyProviderConnected,
  providerConnectedForModel,
  usePreferencesStore,
  useHostModels,
  usePreference,
} from '@patch/client';
import { useEffect, useMemo, useState } from 'react';
import { accountChoice, accountRows, backendIdForModel, errorCopy } from '@patch/wire';
import { modelSpent, useCredit } from '../../lib/credit.js';
import { formatReset } from '../../lib/usage.js';
import { useUiStore } from '../../stores/uiStore.js';

// How many chips the Model row offers (spec/14 §8), the account default first.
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
  const updateDraft = useNewChatDraftStore((s) => s.update);
  const draftModel = useNewChatDraftStore((s) => s.drafts[draftId]?.model);
  const pushError = useUiStore((s) => s.pushError);
  const [model, setModel] = useState<string | null>(draftModel ?? null);
  const [preferredAccountId, setPreferredAccountId] = useState<string | null>(null);
  useEffect(() => {
    updateDraft(draftId, model === null ? { model: undefined } : { model });
  }, [model, draftId, updateDraft]);
  // Whether this host can run a chat is answered once here. `null` = not
  // reported yet; only a definite `false` blocks, so a slow first report does
  // not flash a wall of red on every load.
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
  // What an omitted `model` resolves to: the account's default, which the host
  // reports as `host.host.defaultModel`. `null` until it has reached that host,
  // where a spawn naming no model is an error the host raises.
  const hostModel = usePresenceStore((s) => hostDefaultModel(s.hosts, pickerHostId));
  const effectiveModel = model ?? hostModel;
  // Automatic until a person picks an account chip; only that pick is sent (spec/10 § Choosing an account).
  const shared = usePreferencesStore((st) => st.shared);
  const hosts = usePresenceStore((st) => st.hosts);
  const credit = useCredit(pickerHostId, preferredAccountId);
  const accounts = accountChoice({
    pinnedId: preferredAccountId,
    ranOnId: chosenAccount?.activeAccountId,
    model: effectiveModel,
    hostId: pickerHostId,
    secrets: shared?.secrets,
    rows: accountRows(hosts, shared),
    now: Date.now(),
    formatAt: formatReset,
  });
  // The Model row's chips (spec/14 §8): the account default, then the head of
  // the catalogue the pop-up lists — a shortcut into it, never a second source.
  const catalogModels = useHostModels(pickerHostId).models;
  const quickModels = useMemo(() => {
    const ids = catalogModels.map((m) => m.id);
    const out: string[] = hostModel !== null && ids.includes(hostModel) ? [hostModel] : [];
    for (const id of ids) {
      if (out.length === QUICK_MODEL_COUNT) break;
      if (!out.includes(id)) out.push(id);
    }
    return out;
  }, [catalogModels, hostModel]);
  // If the account default's provider is spent, start on the first catalogue
  // model whose provider has usage left, until the user picks one.
  useEffect(() => {
    if (model !== null || hostModel === null || catalogModels.length === 0) return;
    if (!modelSpent(hostModel, credit.rows, credit.apiKeyProviders)) return;
    const next = catalogModels.find((m) => !modelSpent(m.id, credit.rows, credit.apiKeyProviders));
    if (next) setModel(next.id);
  }, [model, hostModel, catalogModels, credit]);

  const accountDefaultModel = usePreference((p) => p.defaultModel);
  const updatePreferences = usePreferencesStore((st) => st.update);
  function makeDefaultModel(): void {
    if (effectiveModel === null) return;
    void updatePreferences({ defaultModel: effectiveModel }).catch((err: Error) =>
      pushError(errorCopy.title('settingsNotSaved'), { detail: err }),
    );
  }

  return {
    hostId: pickerHostId,
    model,
    chooseModel: setModel,
    accounts,
    preferredAccountId: accounts.pinned,
    chooseAccount: setPreferredAccountId,
    hostHasCreditSource,
    noAI,
    signedOut,
    hostModel,
    effectiveModel,
    credit,
    catalogModels,
    quickModels,
    accountDefaultModel,
    makeDefaultModel,
  };
}

export type ModelChoice = ReturnType<typeof useModelChoice>;
