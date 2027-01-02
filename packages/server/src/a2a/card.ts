// The agent card: who this server is, where it answers and how to sign in.

import { A2A_VERSION, CHAT_EXTENSION, RPC_PATH } from './protocol.js';

export const agentCard = (origin: string, version: string) => ({
  name: 'Patch',
  description: 'The agents working in the chats of a connected app.',
  version,
  documentationUrl: CHAT_EXTENSION,
  supportedInterfaces: [
    { url: `${origin}${RPC_PATH}`, protocolBinding: 'JSONRPC', protocolVersion: A2A_VERSION },
  ],
  capabilities: {
    streaming: false,
    pushNotifications: false,
    extendedAgentCard: false,
    extensions: [
      {
        uri: CHAT_EXTENSION,
        description:
          "The chat a task is in: its title and address, the app's own id for it, whether completed work gave a result, and whether its computer is offline.",
        required: false,
      },
    ],
  },
  securitySchemes: {
    appKey: {
      httpAuthSecurityScheme: {
        scheme: 'Bearer',
        description:
          "The app's key, from Settings > Connected apps. The app must be allowed to read its chats over A2A there.",
      },
    },
  },
  securityRequirements: [{ schemes: { appKey: { list: [] } } }],
  defaultInputModes: ['text/plain'],
  defaultOutputModes: ['text/markdown'],
  skills: [
    {
      id: 'chats',
      name: 'Chats',
      description: "Lists the work in the app's chats and reads how each piece stands. Read only.",
      tags: ['status', 'read-only'],
    },
  ],
});
