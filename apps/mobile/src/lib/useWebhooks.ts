import { useScreenLoad } from '@patch/client';
import type { WebhookAddressView, WebhookGroupView } from '@patch/wire/jobs';
import { api } from '../api/rest';

/** Every webhook and group, read when the screen opens and again on `retry` (after a change). */
export const useWebhooks = (): ReturnType<
  typeof useScreenLoad<{ addresses: WebhookAddressView[]; groups: WebhookGroupView[] }>
> =>
  useScreenLoad('webhooks', async () => {
    const [a, g] = await Promise.all([api.listAddresses(), api.listWebhookGroups()]);
    return { addresses: a.addresses, groups: g.groups };
  });
