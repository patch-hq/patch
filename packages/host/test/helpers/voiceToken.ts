import { generateUserKeypair, mintVoiceToken, type MintVoiceTokenOptions } from '@patch/auth';

type Claims = Omit<MintVoiceTokenOptions, 'privateKey' | 'nowMs' | 'ttlMs'> & { exp?: number };

/** A throwaway account key: the public half goes to the audio server, `mint` signs tokens with the private half. */
export function voiceTestKeys(): { publicKey: string; mint: (claims: Claims) => Promise<string> } {
  const { privateKey, publicKey } = generateUserKeypair();
  return {
    publicKey,
    mint: async ({ exp, ...claims }) =>
      (
        await mintVoiceToken({
          privateKey,
          ...claims,
          nowMs: exp ?? Date.now() + 60_000,
          ttlMs: 0,
        })
      ).token,
  };
}
