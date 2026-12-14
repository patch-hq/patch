// A settings number field for a value with no presets: any number in its range,
// zero included, and nothing outside it.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { NumberInput } from '../routes/settings/NumberInput.js';

afterEach(cleanup);

function setup(over: { min?: number; max?: number; integer?: boolean } = {}) {
  const onCommit = vi.fn();
  render(<NumberInput value={30} onCommit={onCommit} ariaLabel="Wait" testid="n" {...over} />);
  return { input: screen.getByTestId('n') as HTMLInputElement, onCommit };
}

describe('NumberInput', () => {
  it('commits zero and any large value when the floor is 0 and there is no ceiling', () => {
    const { input, onCommit } = setup({ min: 0, integer: true });
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.change(input, { target: { value: '86400000' } });
    expect(onCommit.mock.calls).toEqual([[0], [86400000]]);
  });

  it('never commits below the floor, above the ceiling, a fraction of a whole number, or an empty field', () => {
    const { input, onCommit } = setup({ min: 0, max: 1, integer: false });
    for (const bad of ['', '-0.1', '1.5']) fireEvent.change(input, { target: { value: bad } });
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(input.value).toBe('30');
  });

  it('accepts a negative value when there is no floor', () => {
    const { input, onCommit } = setup({ max: 0 });
    fireEvent.change(input, { target: { value: '-4.5' } });
    fireEvent.change(input, { target: { value: '0.5' } });
    expect(onCommit.mock.calls).toEqual([[-4.5]]);
  });
});
