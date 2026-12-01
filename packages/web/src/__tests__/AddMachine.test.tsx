import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { formatMb, joinProblem, JoinProgress, stagesDone } from '../components/AddMachine.js';

describe('the stages a joining machine reports', () => {
  it('counts the stages finished, never walking past the last', () => {
    expect(stagesDone('waiting')).toBe(0);
    expect(stagesDone('connected')).toBe(0);
    expect(stagesDone('download')).toBe(1);
    expect(stagesDone('start')).toBe(2);
  });

  it('counts the download in 2^20-byte megabytes, at least 1', () => {
    expect(formatMb(48_234_496)).toBe('46 MB');
    expect(formatMb(10)).toBe('1 MB');
  });

  it('shows Connected done, the download active with its size, and Start agents waiting', () => {
    render(<JoinProgress status={{ stage: 'download', total: 48_234_496, expiresAt: 1 }} />);
    expect(document.querySelector('[data-stage=connected]')).toHaveAttribute('data-state', 'done');
    expect(document.querySelector('[data-stage=download]')).toHaveAttribute('data-state', 'active');
    expect(screen.getByText('46 MB')).toBeInTheDocument();
    expect(document.querySelector('[data-stage=start]')).toHaveAttribute('data-state', 'todo');
  });

  it('shows every stage done once finished', () => {
    render(<JoinProgress status={{ stage: 'done', expiresAt: 1 }} />);
    expect(document.querySelectorAll('[data-state=done]')).toHaveLength(3);
  });

  it('says a failure in words', () => {
    render(<JoinProgress status={{ stage: 'failed', message: 'no space left', expiresAt: 1 }} />);
    expect(screen.getByTestId('add-machine-failed')).toHaveTextContent('no space left');
  });
});

describe('what the server refused', () => {
  it('is never a bare code', () => {
    expect(joinProblem(new Error('no_address'))).toMatch(/cannot reach it/);
    expect(joinProblem(new Error('nothing_published'))).toMatch(/No host build/);
    expect(joinProblem(new Error('boom'))).toBe('Could not get a command: boom');
  });
});
