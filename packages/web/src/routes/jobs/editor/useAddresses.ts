import { useQuery } from '@tanstack/react-query';
import { webhookPreset, type JobTrigger, type WebhookAddressView } from '@patch/wire/jobs';
import { api } from '../../../api/rest.js';

/** The account's webhook addresses, each with how many jobs listen on it. */
export function useAddresses(): { addresses: readonly WebhookAddressView[]; loaded: boolean } {
  const { data, isSuccess } = useQuery({
    queryKey: ['addresses'],
    queryFn: () => api.listAddresses(),
  });
  return { addresses: data?.addresses ?? [], loaded: isSuccess };
}

/** The sender's name for a job's trigger, from its address: "Todoist", or nothing for any service. */
export function useSenderLabel(trigger: JobTrigger): string | undefined {
  const { addresses } = useAddresses();
  if (trigger.type !== 'webhook') return undefined;
  return webhookPreset(addresses.find((a) => a.id === trigger.address)?.preset)?.label;
}
