import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AppErrorBoundary } from '../components/AppErrorBoundary.js';

function Boom(): never {
  throw new TypeError('e.responding is not a function');
}

describe('root error boundary', () => {
  it('shows the error page with the stack under Details instead of unmounting to nothing', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <AppErrorBoundary resetKey="root">
        <Boom />
      </AppErrorBoundary>,
    );
    expect(screen.getByTestId('app-error')).toBeInTheDocument();
    expect(screen.getByTestId('app-error-detail')).toHaveTextContent(
      'e.responding is not a function',
    );
    expect(screen.getByTestId('app-error-reload')).toBeInTheDocument();
  });
});
