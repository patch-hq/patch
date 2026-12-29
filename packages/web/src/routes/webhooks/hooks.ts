// The reads and writes the Webhooks pages share: one query per list, and one place that says
// what to refetch when something changes, so no page keeps its own copy of a list.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { errorCopy } from '@patch/wire';
import type { LoadView } from '@patch/client';
import { useQueryView } from '../../lib/useQueryView.js';
import type { WebhookAddressView, WebhookGroupView } from '@patch/wire/jobs';
import { api } from '../../api/rest.js';
import { useUiStore } from '../../stores/uiStore.js';
import { describeApiError } from '../jobs/editor/describeApiError.js';

export function useAddressList(): {
  addresses: readonly WebhookAddressView[];
  loaded: boolean;
  error: Error | null;
  view: LoadView;
  retry(): void;
} {
  const read = useQuery({
    queryKey: ['addresses'],
    queryFn: () => api.listAddresses(),
  });
  const { data, isSuccess, error } = read;
  return {
    addresses: data?.addresses ?? [],
    loaded: isSuccess,
    error: error as Error | null,
    ...useQueryView(read, ['addresses']),
  };
}

export function useGroupList(): {
  groups: readonly WebhookGroupView[];
  loaded: boolean;
  error: Error | null;
  view: LoadView;
  retry(): void;
} {
  const read = useQuery({
    queryKey: ['webhook-groups'],
    queryFn: () => api.listWebhookGroups(),
  });
  const { data, isSuccess, error } = read;
  return {
    groups: data?.groups ?? [],
    loaded: isSuccess,
    error: error as Error | null,
    ...useQueryView(read, ['webhook-groups']),
  };
}

/** A write that refreshes the lists and says why it failed, as a toast. */
export function useWebhookWrite<V = void, R = unknown>(
  verb: Parameters<typeof errorCopy.failed>[0],
  run: (v: V) => Promise<R>,
  after?: (r: R, v: V) => void,
) {
  const qc = useQueryClient();
  const pushError = useUiStore((s) => s.pushError);
  return useMutation({
    mutationFn: run,
    onSuccess: (r, v) => {
      void qc.invalidateQueries({ queryKey: ['addresses'] });
      void qc.invalidateQueries({ queryKey: ['webhook-groups'] });
      void qc.invalidateQueries({ queryKey: ['jobs'] });
      void qc.invalidateQueries({ queryKey: ['webhook-subscriptions'] });
      after?.(r, v);
    },
    onError: (e) => pushError(errorCopy.failed(verb), { detail: describeApiError(e) }),
  });
}
