// @patch/auth — auth primitives consumed by the server, host, and surfaces.
//
// See packages/auth/README.md for the trust model.

export {
  generateUserKeypair,
  loadUserIdentity,
  getAccountId,
  type UserKeypair,
  type RandomBytesFn,
} from './identity.js';

export {
  mintSurfaceCredential,
  verifySurfaceCredential,
  SURFACE_KINDS,
  DEVICE_SURFACE_KINDS,
  isDeviceSurfaceKind,
  type DeviceSurfaceKind,
  SURFACE_CREDENTIAL_DEFAULT_TTL_SECONDS,
  type SurfaceKind,
  type SurfaceCredentialClaims,
  type MintSurfaceCredentialOptions,
  type VerifySurfaceCredentialOptions,
} from './jwt.js';

export {
  HOST_KEY_FILE,
  mintDaemonKey,
  verifyDaemonKey,
  type DaemonKeyClaims,
  type MintDaemonKeyOptions,
} from './daemon-key.js';

export {
  signHostRegistration,
  verifyHostRegistration,
  type HostRegistration,
} from './host-registration.js';

export {
  mintVoiceToken,
  verifyVoiceToken,
  VoiceTokenError,
  VOICE_TOKEN_TTL_MS,
  VOICE_TOKEN_TYP,
  type VoiceTokenClaims,
  type VoiceTokenErrorCode,
  type MintVoiceTokenOptions,
  type VerifyVoiceTokenOptions,
} from './voice-token.js';

export {
  bindDeviceKey,
  hostProofHolds,
  provesConnection,
  provesRequest,
  renewSurfaceCredential,
  RENEWAL_PROOF_WINDOW_SECONDS,
  signHostProof,
  signRequest,
  type BindDeviceKeyOptions,
  type BindDeviceKeyResult,
  type DeviceKeyRefusal,
  type HostProof,
  type RenewalRefusal,
  type RenewalResult,
  type RenewSurfaceCredentialOptions,
} from './renewal.js';

export {
  createPairingNonce,
  completePairing,
  InMemoryPairingNonceStore,
  PAIRING_NONCE_TTL_MS,
  PAIRING_NONCE_BYTES,
  type CreatedPairingNonce,
  type CreatePairingNonceOptions,
  type CompletePairingOptions,
  type PairingNonceRecord,
  type PairingNonceStore,
} from './pairing.js';

export {
  loadClaudeOAuth,
  // Patch's own credential store — the only source consulted once it exists.
  loadLegacyClaudeOAuth,
  resolvePatchStorePath,
  readPatchStore,
  writePatchStore,
  seedPatchStore,
  disconnectPatchStore,
  connectPatchStore,
  addPatchStoreAccount,
  listPatchStoreAccounts,
  findAccountByOrganization,
  setAccountOrganization,
  DEFAULT_ACCOUNT_ID,
  type PatchStoredCredential,
  type PatchStoreContents,
  type ClaudeStoredAccount,
  clearClaudeOAuth,
  getClaudeOAuthToken,
  resolveClaudeConfigPath,
  refreshClaudeOAuth,
  validateClaudeOAuthToken,
  persistClaudeOAuth,
  isClaudeOAuthStale,
  CLAUDE_OAUTH_TOKEN_URL,
  CLAUDE_OAUTH_CLIENT_ID,
  CLAUDE_OAUTH_REFRESH_SKEW_MS,
  ANTHROPIC_API_VERSION,
  ANTHROPIC_OAUTH_BETA,
  ANTHROPIC_VALIDATE_URL,
  type ClaudeTokenValidation,
  type ValidateClaudeOAuthOptions,
  type ClaudeOAuthCredentials,
  type ClaudeOAuthSourceKind,
  type LoadClaudeOAuthOptions,
  type ClearClaudeOAuthOptions,
  type ClearClaudeOAuthResult,
  type RefreshClaudeOAuthOptions,
  type PersistClaudeOAuthOptions,
} from './claude-oauth.js';

export {
  fetchClaudeUsage,
  anthropicAuthHeaders,
  fetchClaudeOrganizationId,
  readUsageHeaders,
  ORGANIZATION_HEADER,
  ANTHROPIC_IDENTITY_URL,
  type ClaudeUsageScope,
  type ClaudeUsageWindow,
  type ClaudeUsageReading,
  type ClaudeUsageResult,
  type ClaudeUsageOptions,
} from './claude-usage.js';

export { RevocationStore, type RevocationStoreInterface } from './revocation.js';

export {
  AuthError,
  ClaudeOAuthMissingError,
  ClaudeOAuthMalformedError,
  PairingNonceExpiredError,
  PairingNonceUnknownError,
  PairingKindRefusedError,
  CredentialVerificationError,
  CredentialExpiredError,
  CredentialBindingError,
  CredentialMissingExpError,
  CredentialFutureIatError,
} from './errors.js';

export {
  startClaudeSignIn,
  parseClaudeSignInCode,
  exchangeClaudeSignInCode,
  listenForClaudeSignIn,
  ClaudeSignInError,
  CLAUDE_SIGNIN_AUTHORIZE_URL,
  CLAUDE_SIGNIN_REDIRECT_URL,
  CLAUDE_SIGNIN_TOKEN_URL,
  CLAUDE_SIGNIN_SCOPE,
  CLAUDE_SIGNIN_TOKEN_SECONDS,
  type ClaudeSignInStart,
  type ClaudeSignInStartOptions,
  type ClaudeLoopbackListener,
  type ExchangeClaudeCodeOptions,
} from './claude-signin.js';
export {
  CHATGPT_CLIENT_ID,
  CHATGPT_ISSUER,
  CHATGPT_VERIFICATION_URL,
  ChatGPTSignInError,
  chatgptLoginFromTokens,
  exchangeChatGPTDeviceCode,
  pollChatGPTDeviceCode,
  requestChatGPTDeviceCode,
  type ChatGPTDeviceCode,
  type ChatGPTDevicePoll,
  type ChatGPTFetchOptions,
  type ChatGPTLogin,
  type ChatGPTTokens,
} from './chatgpt-signin.js';

export {
  RELEASE_PUBLIC_KEY,
  STABLE_PUBLIC_KEY,
  RELEASE_MANIFEST,
  RELEASE_SIGNATURE,
  RELEASE_NAMESPACE,
  ReleaseRefused,
  verifyRelease,
  verifyVoiceRelease,
  VOICE_RELEASE_MANIFEST,
  VOICE_RELEASE_SIGNATURE,
  VOICE_RELEASE_APP,
  isStableRelease,
  checkReleaseFile,
  checkPinned,
  checkReleaseIsNewer,
  compareVersions,
  type ReleaseManifest,
  type ReleaseFile,
  type ReleaseHost,
} from './release.js';

export { PINS, downloadPinned, type PinnedDownload } from './pins.js';
