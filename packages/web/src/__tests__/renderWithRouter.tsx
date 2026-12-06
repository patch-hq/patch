import { render as rtlRender } from '@testing-library/react';
import type { RenderResult } from '@testing-library/react';
import { createElement } from 'react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';

/** `render` inside a router, for components that call `useNavigate`. */
export function render(ui: ReactElement): RenderResult {
  return rtlRender(ui, {
    wrapper: ({ children }: { children?: React.ReactNode }) =>
      createElement(MemoryRouter, null, children),
  });
}
