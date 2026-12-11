import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { NavButtons } from '../components/NavButtons.js';
import { focusedRef } from '../model/select.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { chat, group, layout, single, split, ws } from './layoutFixtures.js';

const store = () => useLayoutStore.getState();
const disabled = (id: string) => (screen.getByTestId(id) as HTMLButtonElement).disabled;

beforeEach(() => store().load(single([chat('a')])));

describe('NavButtons', () => {
  it('are real buttons, Back first, disabled until there is somewhere to go', () => {
    render(<NavButtons />);
    expect(screen.getByTestId('nav-history').firstElementChild).toBe(
      screen.getByTestId('nav-back'),
    );
    expect(screen.getByTestId('nav-back').tagName).toBe('BUTTON');
    expect(disabled('nav-back')).toBe(true);
    expect(disabled('nav-forward')).toBe(true);
    act(() => store().place(chat('b'), 'open'));
    expect(disabled('nav-back')).toBe(false);
    expect(disabled('nav-forward')).toBe(true);
  });

  it('step the one app-wide history, restoring the previous subject in its group', () => {
    store().load(
      layout(
        split('s', 'row', group('g1'), group('g2')),
        'g1',
        ws('g1', [chat('a')]),
        ws('g2', [chat('b')]),
      ),
    );
    render(<NavButtons />);
    act(() => store().place(chat('b'), 'open'));
    act(() => store().place(chat('c'), 'open'));
    fireEvent.click(screen.getByTestId('nav-back'));
    expect(focusedRef(store())).toEqual(chat('b'));
    expect(store().focusedGroupId).toBe('g2');
    fireEvent.click(screen.getByTestId('nav-forward'));
    expect(focusedRef(store())).toEqual(chat('c'));
  });
});
