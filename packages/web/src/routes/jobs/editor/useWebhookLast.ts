import { useQuery } from '@tanstack/react-query';
import type { WebhookLast } from '@patch/wire/jobs';
import { api } from '../../../api/rest.js';

/** The latest request this webhook received and the latest it turned away. */
export function useWebhookLast(jobId: string | undefined): WebhookLast | undefined {
  const { data } = useQuery({
    queryKey: ['job-webhooks', jobId],
    queryFn: () => api.jobWebhooks(jobId as string),
    enabled: jobId !== undefined,
  });
  return data?.last;
}
