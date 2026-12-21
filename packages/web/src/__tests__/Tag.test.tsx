import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Tag } from '../components/Tag.js';

describe('Tag', () => {
  it('is a neutral tag without a tone', () => {
    render(<Tag data-testid="t">Note</Tag>);
    expect(screen.getByTestId('t').className).toBe('tag');
  });

  it('adds the tone and keeps the feature class beside it', () => {
    render(
      <Tag tone="accent" className="mm-pill" data-testid="t">
        Live
      </Tag>,
    );
    expect(screen.getByTestId('t').className).toBe('tag tag-accent mm-pill');
  });
});
