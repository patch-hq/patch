// A request waiting for a person (spec/14 § Requests): its title and values as plain text, then Allow and Deny. What it
// says comes with the request; nothing here words it. The values are an agent's, so they are only ever drawn as text.

import { useLayoutEffect, useRef, useState, type JSX, type RefObject } from 'react';
import { Check, ChevronDown, X } from 'lucide-react';
import {
  answerRequest,
  useAnswerState,
  type OpenRequest,
  type RequestAnswer,
  type Answerer,
} from '@patch/client';
import { labelText, type CardDetail } from '@patch/wire';
import { useQuery } from '@tanstack/react-query';
import { screenNeedsLine, useChatStore, useHostName } from '@patch/client';
import { api } from '../../api/rest.js';
import { MenuButton } from '../MenuButton.js';

/** How many lines of a command, message or diff show before `Show all`. */
const CUT = 5;
const BOXED = new Set<CardDetail['kind']>(['quote', 'command', 'diff']);
const DIFF_LINE: Record<string, string> = { '+': 'add', '-': 'del' };

function Boxed({ detail: { kind, value } }: { detail: CardDetail }): JSX.Element {
  const [all, setAll] = useState(false);
  const [clipped, setClipped] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const lines = value.split('\n');
  // Only the lines that show are drawn until the rest is asked for, so a huge diff costs nothing.
  const shown = all ? lines : lines.slice(0, CUT);
  useLayoutEffect(() => {
    const el = box.current!;
    setClipped(!all && (lines.length > CUT || el.scrollHeight > el.clientHeight + 1));
  }, [all, lines.length, value]);
  return (
    <>
      <div ref={box} className="rq-box" data-kind={kind} data-cut={all ? undefined : ''}>
        {shown.map((line, i) => (
          <span key={i} data-line={kind === 'diff' ? DIFF_LINE[line[0] ?? ''] : undefined}>
            {line}
            {'\n'}
          </span>
        ))}
      </div>
      {clipped ? (
        <button type="button" className="rq-more" onClick={() => setAll(true)}>
          {lines.length > CUT ? `Show all ${lines.length} lines` : 'Show all'}
        </button>
      ) : null}
    </>
  );
}

/** What the computer still needs before screen control can work, so the person knows before they allow it. */
function ScreenNeeds({ chatId }: { chatId: string }): JSX.Element | null {
  const hostId = useChatStore((s) => s.chats[chatId]?.hostId ?? '');
  const hostName = useHostName(hostId);
  const { data } = useQuery({ queryKey: ['computer-use'], queryFn: () => api.computerUse() });
  const line = screenNeedsLine(
    data?.hosts.find((h) => h.hostId === hostId)?.screen?.blocked,
    hostName,
  );
  if (line === null) return null;
  return (
    <p className="rq-about" data-testid="screen-needs">
      {line}
    </p>
  );
}

export function RequestBody({ request }: { request: OpenRequest }): JSX.Element {
  const { title, about, details } = request;
  return (
    <div className="dc-body rq-body" data-testid="request-body">
      <p className="dc-title" data-testid="request-title">
        {title}
      </p>
      {about === undefined ? null : <p className="rq-about">{about}</p>}
      {request.screen ? <ScreenNeeds chatId={request.chatId} /> : null}
      {details.length > 0 ? (
        <dl className="rq-details" data-testid="request-details">
          {details.map((d, i) => (
            <div key={i} data-kind={d.kind} data-boxed={BOXED.has(d.kind) || undefined}>
              {d.label === '' ? null : (
                <dt>
                  {d.given ? <code className="md-inline-code">{d.label}</code> : labelText(d)}
                </dt>
              )}
              <dd>{BOXED.has(d.kind) ? <Boxed detail={d} /> : d.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}

export function RequestAnswers({
  request,
  answerer,
}: {
  request: OpenRequest;
  answerer: RefObject<Answerer | null>;
}): JSX.Element {
  const state = useAnswerState(request);
  const give = (answer: RequestAnswer): void => void answerRequest(request, answer);
  const once: RequestAnswer = { allow: true };
  const off = state.busy || !state.canGive(once);
  const { buttons, levels } = request;
  return (
    <div className="dc-foot" data-testid="request-answers">
      {state.held ? (
        <p className="rq-note" role="status" data-testid="request-held">
          Waiting to send: you are offline.
        </p>
      ) : state.note ? (
        <p className="rq-note" role="status" data-testid="request-note">
          {state.note}
        </p>
      ) : null}
      <div className="dc-verdict">
        <span className={`dc-split${levels.length > 0 ? ' has-menu' : ''}`}>
          <button
            type="button"
            data-answer
            data-key="1"
            className="yes"
            data-testid="request-allow"
            disabled={off}
            onClick={() => give(once)}
          >
            <Check size={16} aria-hidden />
            {buttons.allow}
          </button>
          {levels.length > 0 ? (
            <MenuButton
              triggerProps={{
                className: 'yes dc-split-toggle',
                'data-testid': 'request-levels',
                'data-answer': '',
                'aria-label': 'Allow for longer',
                disabled: state.busy,
              }}
              popup="menu"
              popupClassName="dc-levels"
              popupTestId="request-levels-menu"
              trigger={<ChevronDown size={16} aria-hidden />}
            >
              {(close) =>
                levels.map((l) => (
                  <button
                    key={l.level}
                    type="button"
                    role="menuitem"
                    className="menu-item"
                    data-testid={`request-level-${l.level}`}
                    disabled={!state.canGive({ allow: true, level: l.level })}
                    onClick={() => {
                      close();
                      give({ allow: true, level: l.level });
                    }}
                  >
                    {l.label}
                  </button>
                ))
              }
            </MenuButton>
          ) : null}
        </span>
        <button
          type="button"
          data-answer
          data-key="2"
          className="no"
          data-testid="request-deny"
          disabled={state.sent}
          onClick={() => answerer.current?.deny(request.requestId)}
        >
          <X size={16} aria-hidden />
          {buttons.deny}
        </button>
      </div>
    </div>
  );
}
