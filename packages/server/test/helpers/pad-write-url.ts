// The address that writes to a Pad. An agent op's `frameUrl` only reads, so a
// test that posts changes or opens the editor asks as a signed-in surface does.

import type { FastifyInstance } from 'fastify';

export async function padWriteUrl(
  app: FastifyInstance,
  bearer: string,
  padId: string,
): Promise<string> {
  const res = await app.inject({
    method: 'GET',
    url: `/api/pads/${padId}`,
    headers: { authorization: `Bearer ${bearer}` },
  });
  if (res.statusCode !== 200) throw new Error(`GET pad ${padId}: ${res.statusCode} ${res.body}`);
  return res.json<{ frameUrl: string }>().frameUrl;
}
