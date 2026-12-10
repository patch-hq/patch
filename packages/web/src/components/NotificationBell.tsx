// The notifications bell (spec/09 § bell): what agents sent, newest first,
// unread ones distinct, click to read and open the source chat.

import { jobsPath } from '../routes/jobs/routes.js';
import { ErrorDetail } from './ErrorDetail.js';
import { useEffect, useRef, useState, type JSX } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import { Bell, X } from 'lucide-react';
import { useNotificationsStore } from '../stores/notificationsStore.js';
import { useDismissOnClickOff } from '../lib/dismissOnClickOff.js';
import { relativeTime } from '../lib/relativeTime.js';
import { hostSettingsPath } from '../lib/hostPath.js';
import { useAppTasksStore, useAnyTaskRunning } from '../stores/appTasksStore.js';
import { dismissAppTask } from '../lib/appTasks.js';

export function NotificationBell(): JSX.Element {
  const { items, unread, error, load, markRead } = useNotificationsStore();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const navigate = useNavigate();
  const tasks = useAppTasksStore((s) => s.tasks);
  const finished = useAppTasksStore((s) => s.finished);
  const running = useAnyTaskRunning();
  const unreadAll = unread + finished.filter((f) => !f.read).length;

  useEffect(() => {
    void load();
  }, [load]);

  useDismissOnClickOff(open, [ref, panelRef], () => setOpen(false));

  return (
    <span className="notif-bell" ref={ref}>
      <button
        type="button"
        className="sidebar-collapse-btn notif-bell-btn"
        data-testid="notif-bell"
        aria-label={unreadAll > 0 ? `Notifications, ${unreadAll} unread` : 'Notifications'}
        data-busy={running ? 'true' : undefined}
        aria-expanded={open}
        onClick={() => {
          const r = ref.current?.getBoundingClientRect();
          if (r) setPos({ top: r.bottom + 4, left: Math.max(8, r.left - 8) });
          setOpen((v) => !v);
          void load();
        }}
      >
        <Bell size={16} aria-hidden />
        {running ? <span className="notif-spin" data-testid="notif-spinner" aria-hidden /> : null}
      </button>
      {open
        ? createPortal(
            <div
              className="notif-panel"
              ref={panelRef}
              style={{ top: pos.top, left: pos.left }}
              data-testid="notif-panel"
              role="dialog"
              aria-label="Notifications"
            >
              <div className="notif-panel-head">
                <span>Notifications</span>
                <button
                  type="button"
                  className="notif-markall"
                  data-testid="notif-mark-all"
                  disabled={unreadAll === 0}
                  onClick={() => {
                    useAppTasksStore.getState().markFinishedRead();
                    void markRead({ all: true });
                  }}
                >
                  Mark all read
                </button>
              </div>
              {tasks.length > 0 ? (
                <ul className="notif-tasks" data-testid="notif-tasks">
                  {tasks.map((t) => (
                    <li
                      key={t.id}
                      className={`notif-task${t.state === 'failed' ? ' failed' : ''}`}
                      data-testid={`notif-task-${t.id}`}
                    >
                      <span className="notif-task-label" title={t.label}>
                        {t.label}
                      </span>
                      {t.state === 'failed' ? (
                        <>
                          <button
                            type="button"
                            className="notif-task-x"
                            aria-label="Dismiss"
                            onClick={() => dismissAppTask(t.id)}
                          >
                            <X size={14} aria-hidden />
                          </button>
                          <span className="notif-task-error">{t.error}</span>
                          {t.detail ? (
                            <ErrorDetail detail={t.detail} testId={`notif-task-detail-${t.id}`} />
                          ) : null}
                        </>
                      ) : (
                        <>
                          <span className="notif-task-figure">{t.figure ?? ''}</span>
                          <span
                            className="notif-task-bar"
                            role="progressbar"
                            aria-label={t.label}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={
                              t.progress === null ? undefined : Math.round(t.progress * 100)
                            }
                          >
                            <span
                              className={t.progress === null ? 'indeterminate' : undefined}
                              style={
                                t.progress === null ? undefined : { width: `${t.progress * 100}%` }
                              }
                            />
                          </span>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              ) : null}
              {finished.length > 0 ? (
                <ul className="notif-list" data-testid="notif-finished">
                  {finished.map((f) => (
                    <li key={f.id}>
                      <button
                        type="button"
                        className={`notif-item ${f.read ? 'read' : 'unread'}`}
                        data-testid={`notif-finished-${f.id}`}
                        onClick={() => {
                          useAppTasksStore.getState().readFinished(f.id);
                          setOpen(false);
                          if (f.href !== null) navigate(f.href);
                        }}
                      >
                        <span className="notif-dot" aria-hidden />
                        <span className="notif-msg">{f.message}</span>
                        <span className="notif-time">{relativeTime(f.at)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
              {error ? (
                <div className="notif-empty" data-testid="notif-error">
                  {error}
                </div>
              ) : items.length === 0 && finished.length === 0 && tasks.length === 0 ? (
                <div className="notif-empty" data-testid="notif-empty">
                  Nothing yet.
                </div>
              ) : (
                <ul className="notif-list">
                  {items.map((n) => (
                    <li key={n.id}>
                      <button
                        type="button"
                        className={`notif-item ${n.readAt === null ? 'unread' : 'read'}`}
                        data-testid={`notif-item-${n.id}`}
                        data-read={n.readAt !== null}
                        onClick={() => {
                          void markRead({ ids: [n.id] });
                          setOpen(false);
                          if (n.jobId !== undefined) {
                            navigate(
                              n.runTs !== undefined
                                ? jobsPath({ tab: 'runs', jobId: n.jobId }, n.runTs)
                                : jobsPath({ tab: 'editor', jobId: n.jobId }),
                            );
                          } else if (n.hostId !== undefined) {
                            navigate(hostSettingsPath(n.hostId));
                          } else {
                            navigate(`/chats/${n.chatId}`);
                          }
                        }}
                      >
                        <span className="notif-dot" aria-hidden />
                        <span className="notif-msg">{n.message}</span>
                        <span className="notif-time">{relativeTime(n.sentAt)}</span>
                      </button>
                      {n.jobId !== undefined ? (
                        <span className="notif-links">
                          {n.runTs !== undefined ? (
                            <Link
                              to={jobsPath({ tab: 'runs', jobId: n.jobId }, n.runTs)}
                              data-testid={`notif-run-${n.id}`}
                              onClick={() => {
                                void markRead({ ids: [n.id] });
                                setOpen(false);
                              }}
                            >
                              Run
                            </Link>
                          ) : null}
                          <Link
                            to={jobsPath({ tab: 'editor', jobId: n.jobId })}
                            data-testid={`notif-job-${n.id}`}
                            onClick={() => {
                              void markRead({ ids: [n.id] });
                              setOpen(false);
                            }}
                          >
                            Job
                          </Link>
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>,
            document.body,
          )
        : null}
    </span>
  );
}
