// Who the `patch` command calls as in what this host starts (spec/02 § Control IPC). The command line reads
// PATCH_CHAT_BEARER: a chat's token calls as that chat, an empty one as nobody, and without it the caller is a person.

/** From here on what this host starts calls as nobody, unless its launcher says whose it is. */
export function startAsNobody(): void {
  Object.assign(process.env, asChat(undefined));
  delete process.env['PATCH_CHAT_ID'];
}

/** For what a chat wrote or runs. A chat with no token (archived, or not here) calls as nobody. */
export const asChat = (token: string | undefined) => ({ PATCH_CHAT_BEARER: token ?? '' });

/** The whole environment for what a person wrote or drives. */
export function personsEnv(): NodeJS.ProcessEnv {
  const { PATCH_CHAT_BEARER: _nobody, ...env } = process.env;
  return env;
}
