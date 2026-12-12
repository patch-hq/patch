import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup, screen } from '@testing-library/react';
import { AppErrorBoundary } from '../components/AppErrorBoundary.js';
import { useWebUpdateStore } from '../stores/webUpdateStore.js';

afterEach(cleanup);

describe('AppErrorBoundary', () => {
  function Boom(): never {
    throw new Error('kaboom');
  }

  it('shows the error page with the stack in Details instead of a blank pane', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(
      <AppErrorBoundary resetKey="/a">
        <Boom />
      </AppErrorBoundary>,
    );
    expect(screen.getByTestId('app-error').textContent).toContain('Something broke');
    expect(screen.getByTestId('app-error-detail-text').textContent).toContain('kaboom');
    expect(screen.getByTestId('app-error-reload')).toBeTruthy();
  });

  it('offers a restart instead of a bare error when an update is staged', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    useWebUpdateStore.getState().setAvailable('assets/index-new.js');
    render(
      <AppErrorBoundary resetKey="/a">
        <Boom />
      </AppErrorBoundary>,
    );
    useWebUpdateStore.getState().clear();
    expect(screen.getByTestId('app-error').textContent).toContain('Patch has updated');
    expect(screen.getByTestId('app-error-reload').textContent).toBe('Restart');
  });

  it('the desktop app never shows the previous-version screen: its screens do not go stale mid-run', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    (window as unknown as { patch?: unknown }).patch = { updateWebBundle: vi.fn() };
    useWebUpdateStore.getState().setAvailable('assets/index-new.js');
    render(
      <AppErrorBoundary resetKey="/a">
        <Boom />
      </AppErrorBoundary>,
    );
    useWebUpdateStore.getState().clear();
    delete (window as unknown as { patch?: unknown }).patch;
    expect(screen.getByTestId('app-error').textContent).toContain('Something broke');
    expect(screen.getByTestId('app-error').textContent).not.toContain('previous version');
    expect(screen.getByTestId('app-error-reload').textContent).toBe('Reload');
  });

  it('clears when the route changes', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { rerender } = render(
      <AppErrorBoundary resetKey="/a">
        <Boom />
      </AppErrorBoundary>,
    );
    rerender(
      <AppErrorBoundary resetKey="/b">
        <p>fine</p>
      </AppErrorBoundary>,
    );
    expect(screen.getByText('fine')).toBeTruthy();
  });
});
