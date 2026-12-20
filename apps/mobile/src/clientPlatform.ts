import { configureClient } from '@patch/client';
import { apiUrl } from './config';
import { store } from './lib/credential';

configureClient({
  get storage() {
    return store();
  },
  serverUrl: apiUrl,
});
