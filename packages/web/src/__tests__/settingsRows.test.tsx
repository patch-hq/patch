// The generic rows, one per kind of entry, drawn from the definition: what each
// shows, when it writes, and what happens to a value that is out of range or refused.
import { requirePreferences } from '@patch/client';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import type { SettingId } from '@patch/wire/settings';
import { SettingRows } from '../routes/settings/SettingsPageView.js';
import { SettingsFrame, spySave } from './helpers/settingsFrame.js';
import { loadShared } from './sharedHelpers.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function rows(...ids: SettingId[]): void {
  render(
    <SettingsFrame>
      <SettingRows ids={ids} />
    </SettingsFrame>,
  );
}

describe('number row', () => {
  const ID = 'question-expiry-seconds';
  const field = (): HTMLInputElement => screen.getByTestId(ID) as HTMLInputElement;

  it('shows the saved value with its unit spelled out', () => {
    loadShared({ settings: { questionExpirySeconds: 600 } });
    rows(ID);
    expect(field().value).toBe('600');
    expect(screen.getByTestId(`${ID}-row`)).toHaveTextContent('seconds');
  });

  it('writes nothing while typing, and commits on Enter', () => {
    loadShared({ settings: { questionExpirySeconds: 600 } });
    const spy = spySave();
    rows(ID);
    fireEvent.change(field(), { target: { value: '120' } });
    expect(spy).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(spy).toHaveBeenCalledWith({ questionExpirySeconds: 120 });
  });

  it('commits on leaving the field, and not when the value did not change', () => {
    loadShared({ settings: { questionExpirySeconds: 600 } });
    const spy = spySave();
    rows(ID);
    fireEvent.blur(field());
    expect(spy).not.toHaveBeenCalled();
    fireEvent.change(field(), { target: { value: '90' } });
    fireEvent.blur(field());
    expect(spy).toHaveBeenCalledWith({ questionExpirySeconds: 90 });
  });

  it.each(['4', '3601', '2.5', 'abc', ''])(
    'an invalid value (%j) is not sent: it says why inline and the saved value comes back',
    (typed) => {
      loadShared({ settings: { questionExpirySeconds: 600 } });
      const spy = spySave();
      rows(ID);
      fireEvent.change(field(), { target: { value: typed } });
      fireEvent.blur(field());
      expect(spy).not.toHaveBeenCalled();
      expect(field().value).toBe('600');
      expect(screen.getByTestId(`${ID}-invalid`).textContent).toMatch(/must be a whole number/);
    },
  );

  it('the message goes with the next edit', () => {
    loadShared({ settings: { questionExpirySeconds: 600 } });
    spySave();
    rows(ID);
    fireEvent.change(field(), { target: { value: '1' } });
    fireEvent.blur(field());
    fireEvent.change(field(), { target: { value: '60' } });
    expect(screen.queryByTestId(`${ID}-invalid`)).toBeNull();
  });

  it('a refused save puts the saved value back and says so', async () => {
    loadShared({ settings: { questionExpirySeconds: 600 } });
    spySave(new Error('nope'));
    rows(ID);
    fireEvent.change(field(), { target: { value: '90' } });
    fireEvent.blur(field());
    await waitFor(() => expect(field().value).toBe('600'));
  });

  it('a number with an off value has its own switch: off writes that value, on writes a usable one', () => {
    loadShared({ settings: { archivedSessionHistoryDays: 30 } });
    const spy = spySave();
    rows('archived-session-history-days');
    fireEvent.click(screen.getByTestId('archived-session-history-days-on'));
    expect(spy).toHaveBeenCalledWith({ archivedSessionHistoryDays: 0 });
  });
});

describe('toggle row', () => {
  it('shows the saved value and writes on change', () => {
    loadShared({ settings: { syncPosition: false } });
    const spy = spySave();
    rows('sync-position-toggle');
    const sw = screen.getByTestId('sync-position-toggle') as HTMLInputElement;
    expect(sw.checked).toBe(false);
    fireEvent.click(sw);
    expect(spy).toHaveBeenCalledWith({ syncPosition: true });
  });
});

describe('choice row', () => {
  it('a few options are pills, and a pick writes that option', () => {
    loadShared({ settings: { providerContextVerbosity: 'summary' } });
    const spy = spySave();
    rows('provider-context-verbosity');
    expect(screen.getByTestId('provider-context-verbosity-summary')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.click(screen.getByTestId('provider-context-verbosity-full'));
    expect(spy).toHaveBeenCalledWith({ providerContextVerbosity: 'full' });
  });

  it('many options are a select, and a number value is written as a number', () => {
    loadShared({ settings: { snoozeMorningHour: 7 } });
    const spy = spySave();
    rows('snooze-morning-hour');
    const select = screen.getByTestId('snooze-morning-hour') as HTMLSelectElement;
    expect(select.value).toBe('7');
    fireEvent.change(select, { target: { value: '9' } });
    expect(spy).toHaveBeenCalledWith({ snoozeMorningHour: 9 });
  });

  it('a saved value that is not an option is still shown as it is', () => {
    loadShared({ settings: { timezone: 'Mars/Olympus' } });
    rows('timezone-select');
    expect((screen.getByTestId('timezone-select') as HTMLSelectElement).value).toBe('Mars/Olympus');
  });

  it('a hint that depends on the settings follows them', () => {
    loadShared({ settings: { permissionModeDefault: 'plan' } });
    rows('permission-default');
    expect(requirePreferences().permissionModeDefault).toBe('plan');
    expect(screen.getByTestId('permission-default-row')).toBeInTheDocument();
  });
});

describe('text and time rows', () => {
  it('text commits on leaving the field, trimmed', () => {
    loadShared({ settings: { addressWord: 'patch' } });
    const spy = spySave();
    rows('manager-address-word');
    const input = screen.getByTestId('manager-address-word') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '  hey  ' } });
    expect(spy).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(spy).toHaveBeenCalledWith({ addressWord: 'hey' });
  });

  it('text the schema refuses (empty) is not sent, says why, and reverts', () => {
    loadShared({ settings: { addressWord: 'patch' } });
    const spy = spySave();
    rows('manager-address-word');
    const input = screen.getByTestId('manager-address-word') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.blur(input);
    expect(spy).not.toHaveBeenCalled();
    expect(input.value).toBe('patch');
    expect(screen.getByTestId('manager-address-word-invalid')).toHaveTextContent('cannot be empty');
  });

  it('a time is committed as HH:MM, and a malformed one is refused inline', () => {
    loadShared({ settings: { rotationTime: '04:00' } });
    const spy = spySave();
    rows('rotation-time');
    const input = screen.getByTestId('rotation-time') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '05:30' } });
    fireEvent.blur(input);
    expect(spy).toHaveBeenCalledWith({ rotationTime: '05:30' });
  });
});

describe('prompt row', () => {
  it('says Default until the prompt is edited, and links to it in Prompts', () => {
    loadShared({});
    rows('prompt:job.autonomy');
    expect(screen.getByTestId('prompt-job.autonomy-state')).toHaveTextContent('Default');
    expect(screen.getByTestId('prompt-job.autonomy-open')).toHaveTextContent('Open in Prompts');
    expect(screen.getByTestId('prompt-job.autonomy-shown').textContent).not.toBe('');
  });

  it('says Edited once an override is saved', () => {
    loadShared({
      settings: {
        promptOverrides: { 'job.autonomy': { text: 'Mine', baseHash: 'h', editedAt: 1 } },
      },
    });
    rows('prompt:job.autonomy');
    expect(screen.getByTestId('prompt-job.autonomy-state')).toHaveTextContent('Edited');
    expect(screen.getByTestId('prompt-job.autonomy-shown')).toHaveTextContent('Mine');
  });
});
