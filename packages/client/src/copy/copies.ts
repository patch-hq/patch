import type { AuthOkHost } from '@patch/wire';
import { api } from '../rest/endpoints/index.js';
import { deviceCopy } from './deviceCopy.js';

type Answer<K extends keyof typeof api> = Awaited<ReturnType<(typeof api)[K]>>;

/** The projects (folders) of every host, as the server last listed them. */
export const projectsCopy = () => deviceCopy<Answer<'folders'>>('projects', () => api.folders());
/** The folder roster the sidebar names chats by. */
export const chatFoldersCopy = () =>
  deviceCopy<Answer<'listChatFolders'>>('chat-folders', () => api.listChatFolders());
export const jobsCopy = () => deviceCopy<Answer<'listJobs'>>('jobs', () => api.listJobs());
export const padsCopy = () => deviceCopy<Answer<'listPads'>>('pads', () => api.listPads());
/** The newest artifacts of every chat: the first page of the Artifacts page. */
export const artifactsCopy = () =>
  deviceCopy<Answer<'listArtifacts'>>('artifacts', () => api.listArtifacts());
export const templatesCopy = () =>
  deviceCopy<Answer<'listArtifactTemplates'>>('artifact-templates', () =>
    api.listArtifactTemplates(),
  );
export const padCopy = (id: string) =>
  deviceCopy<Answer<'getPad'>>(`pad:${id}`, () => api.getPad(id));
/** Every host with its last known presence; fed by the socket's greeting, so there is nothing to refresh. */
export const hostsCopy = () =>
  deviceCopy<AuthOkHost[]>('hosts', () =>
    Promise.reject(new Error('hosts come from the greeting')),
  );
