// Settings building blocks (design/settings-redesign): every page is a title,
// then groups — an uppercase label over a rounded card of rows. A row is a
// title with an optional small subtitle on the left and its control on the
// right. Pages compose these and nothing else, so the eleven pages read as one
// thing.

import { useRetryView, usePreferencesStore, waitWords, type LoadView } from '@patch/client';
import { createContext, useContext, useState, type JSX, type ReactNode } from 'react';

/** Changing the Settings page is a navigation of the Settings tab; `SettingsRoute` provides it. `null` is the nav list. */
type ShowSettings = (page: string | null, host?: string) => void;

const SettingsNavContext = createContext<ShowSettings | null>(null);
export const SettingsNavProvider = SettingsNavContext.Provider;

export function useSettingsNav(): ShowSettings {
  const show = useContext(SettingsNavContext);
  if (!show) throw new Error('A settings page was rendered outside SettingsRoute');
  return show;
}

/** The host the Settings tab's ref asks the Hosts page to show. */
const RequestedHostContext = createContext<string | undefined>(undefined);
export const RequestedHostProvider = RequestedHostContext.Provider;
export const useRequestedHost = (): string | undefined => useContext(RequestedHostContext);

/** The prompt the Settings tab's ref asks the Prompts page to scroll to. */
const RequestedPromptContext = createContext<string | undefined>(undefined);
export const RequestedPromptProvider = RequestedPromptContext.Provider;
export const useRequestedPrompt = (): string | undefined => useContext(RequestedPromptContext);

/** A page: back arrow (phone only), title and actions. */
export function SettingsPage({
  title,
  intro,
  experimental = false,
  testid,
  actions,
  fill = false,
  children,
}: {
  title: string;
  /** One line under the title saying what the page is for. */
  intro?: string;
  /** Marks a page that only exists while Experimental features is on. */
  experimental?: boolean;
  testid: string;
  actions?: ReactNode;
  /** Take the whole panel — width and height — instead of a 720px column. */
  fill?: boolean;
  children: ReactNode;
}): JSX.Element {
  const show = useSettingsNav();
  return (
    <div className={fill ? 'set-page fill' : 'set-page'} data-testid={testid}>
      <div className="set-head">
        {/* Phone only: the page is drilled into from the nav list, and this returns to it. */}
        <button
          type="button"
          className="set-back"
          aria-label="Back"
          data-testid="settings-back"
          onClick={() => show(null)}
        >
          ←
        </button>
        <h1 className="display">{title}</h1>
        {experimental ? (
          <span className="set-exp" data-testid="settings-experimental-tag">
            Experimental
          </span>
        ) : null}
        {actions}
      </div>
      {intro ? (
        <p className="set-intro" data-testid="settings-intro">
          {intro}
        </p>
      ) : null}
      {children}
    </div>
  );
}

/**
 * Uppercase label over a card; `after` sits below the card (e.g. "Add account").
 * With `onClose` the label is a button that closes a section opened from a
 * collapsed row.
 */
export function Group({
  label,
  children,
  after,
  testid,
  onClose,
}: {
  label?: string;
  children: ReactNode;
  after?: ReactNode;
  testid?: string;
  onClose?: () => void;
}): JSX.Element {
  return (
    <section className="set-group" data-testid={testid}>
      {label ? (
        <h2 className="set-label">
          {onClose ? (
            <button
              type="button"
              className="set-label-close"
              aria-expanded="true"
              data-testid={testid ? `${testid}-close` : undefined}
              onClick={onClose}
            >
              {label}
              <svg
                className="vs-chev"
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>
          ) : (
            label
          )}
        </h2>
      ) : null}
      <div className="set-card">{children}</div>
      {after}
    </section>
  );
}

export function Row({
  title,
  sub,
  children,
  testid,
  className,
  onClick,
}: {
  title: ReactNode;
  sub?: ReactNode;
  children?: ReactNode;
  testid?: string;
  className?: string;
  /** A row that opens something: the text half becomes the button. */
  onClick?: () => void;
}): JSX.Element {
  const text = (
    <>
      <span className="set-row-title">{title}</span>
      {sub !== undefined && sub !== null && sub !== '' ? (
        <span className="set-sub">{sub}</span>
      ) : null}
    </>
  );
  return (
    <div className={`set-row${className ? ` ${className}` : ''}`} data-testid={testid}>
      {onClick ? (
        <button type="button" className="set-row-text set-row-open" onClick={onClick}>
          {text}
        </button>
      ) : (
        <div className="set-row-text">{text}</div>
      )}
      {children !== undefined ? <div className="set-row-ctrl">{children}</div> : null}
    </div>
  );
}

/**
 * A row that opens: its title and a short summary of what is inside, with the
 * rows themselves underneath once opened. For the things most people never
 * change, so the page stays short (design/voice-settings-redesign).
 */
export function Disclosure({
  title,
  summary,
  testid,
  defaultOpen = false,
  children,
}: {
  title: string;
  summary?: ReactNode;
  testid: string;
  defaultOpen?: boolean;
  children: ReactNode;
}): JSX.Element {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <>
      <div className="set-row vs-more" data-testid={testid}>
        {/* The whole row opens it — the count and the chevron on the right are
            where a click lands, not only the title. */}
        <button
          type="button"
          className="set-row-open vs-more-btn"
          aria-expanded={open}
          data-testid={`${testid}-toggle`}
          onClick={() => setOpen(!open)}
        >
          <span className="set-row-text">
            <span className="set-row-title">{title}</span>
          </span>
          <span className="set-row-ctrl">
            {summary !== undefined && summary !== '' ? (
              <span className="set-sub" data-testid={`${testid}-summary`}>
                {summary}
              </span>
            ) : null}
            <svg
              className="vs-chev"
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d={open ? 'm6 9 6 6 6-6' : 'm9 18 6-6-6-6'} />
            </svg>
          </span>
        </button>
      </div>
      {open ? <div className="vs-kids">{children}</div> : null}
    </>
  );
}

/** A one-line statement inside a card: "Mac hasn't reported yet". */
export function Note({
  children,
  testid,
  role,
}: {
  children: ReactNode;
  testid?: string;
  role?: 'alert';
}): JSX.Element {
  return (
    <p className="set-note" role={role} data-testid={testid}>
      {children}
    </p>
  );
}

/** What a row says for a read with nothing to show: the link, loading, slow or the reason it failed, with a Retry when asking again may help. */
export function LoadNote({
  view,
  failed,
  onRetry,
  testid,
}: {
  view: LoadView;
  failed: string;
  onRetry(): void;
  testid?: string;
}): JSX.Element | null {
  if (view === 'shown') return null;
  return (
    <Note testid={testid} role={view === 'failed' ? 'alert' : undefined}>
      {view === 'failed' ? failed : waitWords(view)}
      {view === 'failed' || view === 'slow' ? (
        <>
          {' '}
          <button type="button" className="set-link" onClick={onRetry}>
            Retry
          </button>
        </>
      ) : null}
    </Note>
  );
}

/** `LoadNote` for the account's settings, which every row that reads `shared` or the device list waits on. */
export function SettingsWait({ testid }: { testid?: string }): JSX.Element | null {
  const error = usePreferencesStore((s) => s.error);
  const { view, retry } = useRetryView(
    { hasValue: false, pending: error === null, error },
    usePreferencesStore.getState().retry,
  );
  return (
    <LoadNote
      view={view}
      failed={`Could not read settings: ${error}`}
      onRetry={retry}
      testid={testid}
    />
  );
}

export function Pills<T extends string>({
  options,
  value,
  onChange,
  disabled,
  testid,
  label,
  labels,
  titles,
  badges,
}: {
  options: readonly T[];
  /** Undefined: nothing chosen yet. */
  value: T | undefined;
  onChange: (next: T) => void;
  disabled?: boolean;
  testid?: string;
  label: string;
  /** What each option reads as, where that is not the option itself. */
  labels?: Partial<Record<T, string>>;
  /** What each option does, shown on hover (spec/14 § Copy — Tooltips). */
  titles?: Partial<Record<T, string>>;
  /** A small mark drawn after an option's label (e.g. the Live mark). */
  badges?: Partial<Record<T, JSX.Element>>;
}): JSX.Element {
  return (
    <div className="set-pills" role="group" aria-label={label} data-testid={testid}>
      {options.map((o) => (
        <button
          key={o}
          type="button"
          className={o === value ? 'on' : undefined}
          aria-pressed={o === value}
          disabled={disabled}
          title={titles?.[o]}
          data-testid={testid ? `${testid}-${o}` : undefined}
          onClick={() => {
            if (o !== value) onChange(o);
          }}
        >
          {labels?.[o] ?? o}
          {badges?.[o]}
        </button>
      ))}
    </div>
  );
}

export function OnlineDot({ online }: { online: boolean }): JSX.Element {
  return (
    <span className={`set-dot${online ? '' : ' off'}`} aria-label={online ? 'online' : 'offline'} />
  );
}
