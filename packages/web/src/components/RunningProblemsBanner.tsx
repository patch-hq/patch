import type { JSX } from 'react';
import { useChatStore } from '@patch/client';
import { Banner } from './Banner.js';

const PROBLEM_TEXT = { process: "Can't list background processes" } as const;

/** What the host could not tell us about the chat's background work, said where it cannot be missed. */
export function RunningProblemsBanner({ chatId }: { chatId: string }): JSX.Element | null {
  const problems = useChatStore((s) => s.running[chatId]?.problems);
  if (!problems?.length) return null;
  return (
    <>
      {problems.map((p) => (
        <Banner key={p.kind} tone="warn" className="banner-chat" testId="running-problem">
          {`${PROBLEM_TEXT[p.kind]}: ${p.message}`}
        </Banner>
      ))}
    </>
  );
}
