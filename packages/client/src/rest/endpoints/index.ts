import { accountsApi } from './accounts.js';
import { appsApi } from './apps.js';
import { attachmentsApi } from './attachments.js';
import { authApi } from './auth.js';
export { signInApi } from './auth.js';
import { checkApi } from './check.js';
import { chatContentApi } from './chatContent.js';
import { chatsApi } from './chats.js';
import { filesApi } from './files.js';
import { glanceApi } from './glance.js';
import { hostsApi } from './hosts.js';
import { jobsApi } from './jobs.js';
import { mediaApi } from './media.js';
import { artifactsApi } from './artifacts.js';
import { padsApi } from './pads.js';
import { permissionsApi } from './permissions.js';
import { reportsApi } from './reports.js';
import { settingsApi } from './settings.js';
import { voiceApi } from './voice.js';

export const api = {
  ...accountsApi,
  ...appsApi,
  ...attachmentsApi,
  ...authApi,
  ...checkApi,
  ...chatContentApi,
  ...chatsApi,
  ...filesApi,
  ...glanceApi,
  ...hostsApi,
  ...jobsApi,
  ...mediaApi,
  ...artifactsApi,
  ...padsApi,
  ...permissionsApi,
  ...reportsApi,
  ...settingsApi,
  ...voiceApi,
};

export type * from './accounts.js';
export type * from './attachments.js';
export type * from './auth.js';
export type * from './chatContent.js';
export type * from './chats.js';
export type * from './files.js';
export type * from './glance.js';
export type * from './hosts.js';
export type * from './jobs.js';
export type * from './artifacts.js';
export type * from './pads.js';
export type * from './reports.js';
export type * from './settings.js';
export type * from './types.js';
export type * from './voice.js';
