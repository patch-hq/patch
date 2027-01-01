// A request for approval (spec/13 § Permission prompts): all the tool was given, a page at a time, and no Approve
// until the last page has been shown.

import React, { useEffect, useRef, useState } from 'react';
import { Box, Text, useInput, useStdout } from 'ink';
import { labelText, requestView, type AskedRequest } from '@patch/wire';

/** The status strip, the question under the request and the space around them. */
const OTHER_ROWS = 6;

/** Keys count once none has been pressed for this long, so that the end of what was being typed answers nothing. */
export const QUIET_MS = 1_000;

/** Cut to lines that fit. Anything past Latin counts as two columns wide, so a line is never too long. */
function wrapped(text: string, columns: number): string[] {
  return text.split('\n').flatMap((line) => {
    const out: string[] = [];
    let at = '';
    let width = 0;
    for (const char of line.replace(/\t/g, '  ')) {
      const wide = char.codePointAt(0)! > 0x2ff ? 2 : 1;
      if (width + wide > columns) {
        out.push(at);
        at = '';
        width = 0;
      }
      at += char;
      width += wide;
    }
    return [...out, at];
  });
}

/** The request as its card says it in the other apps (`requestView`). */
export function requestLines(request: AskedRequest, columns: number): string[] {
  const { tool, about, details } = requestView(request);
  return [
    `⚠ permission requested: ${tool}`,
    ...(about === undefined ? [] : [about]),
    ...details.flatMap((d) =>
      d.kind === 'text' || d.kind === 'path'
        ? [`${labelText(d)}: ${d.value}`]
        : [
            ...(d.label === '' ? [] : [`${labelText(d)}:`]),
            ...wrapped(d.value, columns - 4).map((line) => `  ${line}`),
          ],
    ),
    // Set in, so that no value can start a line as if it were a label.
  ].flatMap((line) => wrapped(line, columns - 2).map((part, i) => (i === 0 ? part : `  ${part}`)));
}

export function RequestPrompt({
  request,
  onAnswer,
}: {
  request: AskedRequest;
  onAnswer: (approve: boolean) => void;
}): React.JSX.Element {
  const { stdout } = useStdout();
  const [size, setSize] = useState({ columns: stdout.columns, rows: stdout.rows });
  const [page, setPage] = useState(0);
  useEffect(() => {
    // The pages are cut anew, so they are read from the first again.
    const resized = (): void => {
      setSize({ columns: stdout.columns, rows: stdout.rows });
      setPage(0);
    };
    stdout.on('resize', resized);
    return (): void => void stdout.off('resize', resized);
  }, [stdout]);

  // Output that is not a terminal has no size.
  const lines = requestLines(request, Math.max(20, (size.columns || 80) - 1));
  const perPage = Math.max(3, (size.rows || 24) - OTHER_ROWS);
  const pages = Math.ceil(lines.length / perPage);
  const last = page === pages - 1;

  const quietSince = useRef(Date.now());
  const listening = useRef(false);
  useInput((char, key) => {
    const now = Date.now();
    listening.current ||= now - quietSince.current >= QUIET_MS;
    quietSince.current = now;
    if (!listening.current) return;
    if (char === 'd' || char === 'n' || key.escape) onAnswer(false);
    else if (last && (char === 'a' || char === 'y')) onAnswer(true);
    else if (!last && (char === ' ' || key.downArrow)) setPage(page + 1);
    else if (page > 0 && key.upArrow) setPage(page - 1);
  });

  return (
    <Box flexDirection="column" marginTop={1}>
      {lines.slice(page * perPage, (page + 1) * perPage).map((line, i) => (
        <Text key={i}>{line === '' ? ' ' : line}</Text>
      ))}
      <Box marginTop={1}>
        <Text>
          {pages > 1 ? `${page + 1}/${pages}  ` : ''}
          {last ? '[a]pprove / [d]eny' : '[space] more / [d]eny'}
        </Text>
      </Box>
    </Box>
  );
}
