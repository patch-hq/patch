import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { api } from '../api/rest.js';
import { SkillField } from '../routes/jobs/editor/SkillField.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('asks again when Retry is pressed after the skills could not load', async () => {
  const skills = vi
    .spyOn(api, 'skills')
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ skills: ['tidy'], paths: {} } as never);
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SkillField value="" onChange={() => {}} testid="skill" folder="/work" hostId="h1" />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(screen.queryByTestId('skill-error')).toBeNull());
  expect(skills).toHaveBeenCalledTimes(2);
});
