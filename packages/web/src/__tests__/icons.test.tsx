import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { CloseIcon, DeleteIcon, CLOSE_ICON_SIZE } from '../components/icons.js';

describe('shared delete/close icons', () => {
  it('CloseIcon renders an svg at the shared size and is decorative', () => {
    const { container } = render(<CloseIcon />);
    const svg = container.querySelector('svg')!;
    expect(svg).not.toBeNull();
    expect(svg.getAttribute('width')).toBe(String(CLOSE_ICON_SIZE));
    expect(svg.getAttribute('height')).toBe(String(CLOSE_ICON_SIZE));
    // Decorative — labelling lives on the wrapping button (aria-label/title).
    expect(svg.getAttribute('aria-hidden')).toBe('true');
  });

  it('both icons accept a size override for tight clusters', () => {
    const del = render(<DeleteIcon size={16} />);
    expect(del.container.querySelector('svg')!.getAttribute('width')).toBe('16');
    const close = render(<CloseIcon size={22} />);
    expect(close.container.querySelector('svg')!.getAttribute('width')).toBe('22');
  });
});
