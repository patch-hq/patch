import { useState, type JSX } from 'react';
import { api } from '../../api/rest.js';
import { useLayoutStore } from '../../stores/layoutStore.js';
import { useWebhookWrite } from './hooks.js';
import { SENDER_BEARER, justCreated, senderCreate, senderOptions } from './model.js';
import { PageHead } from './PageHead.js';
import { Select } from '../../components/Select.js';

/**
 * A webhook before it exists: a name and who sends to it. Creating it opens its page on Settings,
 * where the URL and the secret are to copy into the sender.
 */
export function NewWebhook({ tabId }: { tabId: string }): JSX.Element {
  const [name, setName] = useState('');
  const [sender, setSender] = useState(SENDER_BEARER);
  const create = useWebhookWrite(
    'create',
    () => api.createAddress(senderCreate(name.trim(), sender)),
    ({ address }) => {
      justCreated.add(address.id);
      useLayoutStore.getState().promote(tabId, { kind: 'webhook', addressId: address.id });
    },
  );
  return (
    <main className="jl-page wh-page" data-testid="wh-new-page">
      <PageHead
        crumb="Webhooks"
        title={
          <input
            className="wh-name-in"
            aria-label="Name"
            placeholder="Name"
            data-testid="wh-new-name"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        }
      />
      <form
        className="wh-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) create.mutate();
        }}
      >
        <label className="wh-fl">
          <span>Sender</span>
          <Select
            value={sender}
            data-testid="wh-new-sender"
            onChange={(e) => setSender(e.target.value)}
          >
            {senderOptions().map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </label>
        <div className="wh-bar">
          <button
            type="submit"
            className="btn btn-primary btn-lg"
            disabled={!name.trim() || create.isPending}
            data-testid="wh-create"
          >
            Create
          </button>
          <button
            type="button"
            className="btn btn-lg"
            onClick={() => void useLayoutStore.getState().closeTab(tabId)}
          >
            Cancel
          </button>
        </div>
      </form>
    </main>
  );
}
