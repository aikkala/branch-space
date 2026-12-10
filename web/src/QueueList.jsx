import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { canMove, queueOrder } from './runQueue.js';

/**
 * The project's queue as a list, opened from the top bar's "Queue" count: what runs now from it, then what waits, in the
 * order it will start. Each waiting command can be moved up or down, put first, started now or taken out (the same
 * things its card or Console tab offers). `jobs`: every job the page has; `onClose`; `toast`.
 */
export function QueueList({ jobs = [], onClose, toast }) {
  const ref = useRef(null);
  const [busy, setBusy] = useState(null);
  const running = jobs.filter((j) => j?.queue && j.status === 'running');
  const waiting = queueOrder(jobs);

  useEffect(() => {
    const away = (e) => !ref.current?.contains(e.target) && !e.target.closest?.('.queue-toggle') && onClose();
    const key = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', away);
      window.removeEventListener('keydown', key);
    };
  }, [onClose]);

  const act = async (id, what, url, body) => {
    setBusy(`${id}:${what}`);
    try {
      await api(`/api/chat-jobs/${encodeURIComponent(id)}/${url}`, body ?? {});
    } catch (err) {
      toast?.(err.message, 'error');
    } finally {
      setBusy(null);
    }
  };
  const words = (j) => `${j.name ? `${j.name}: ` : ''}${j.command}`;
  const where = (j) => (j.branch ? `on ${j.branch}` : '');

  return (
    <div ref={ref} className="queue-list" role="dialog" aria-label="The queue">
      <p className="menu-heading">The queue: heavy commands that run one at a time, each starting when the one before ends.</p>
      {!running.length && !waiting.length && <p className="menu-hint">Nothing runs or waits in the queue.</p>}
      {running.map((j) => (
        <div key={j.id} className="queue-row running">
          <span className="queue-place">Running</span>
          <span className="queue-cmd" title={words(j)}>{words(j)}<span className="menu-hint">{where(j)}</span></span>
        </div>
      ))}
      {waiting.map((j, i) => (
        <div key={j.id} className="queue-row">
          <span className="queue-place">{i + 1}.</span>
          <span className="queue-cmd" title={words(j)}>{words(j)}<span className="menu-hint">{where(j)}</span></span>
          <span className="queue-buttons">
            <button disabled={!!busy || !canMove(jobs, j.id, 'up')} onClick={() => act(j.id, 'first', 'move', { to: 'first' })}
                    title="Put it first in line" aria-label="Put first">⤒</button>
            <button disabled={!!busy || !canMove(jobs, j.id, 'up')} onClick={() => act(j.id, 'up', 'move', { to: 'up' })}
                    title="Move it one place up" aria-label="Move up">↑</button>
            <button disabled={!!busy || !canMove(jobs, j.id, 'down')} onClick={() => act(j.id, 'down', 'move', { to: 'down' })}
                    title="Move it one place down" aria-label="Move down">↓</button>
            <button disabled={!!busy} onClick={() => act(j.id, 'start', 'start-now')}
                    title="Skip the queue: start it right away, beside whatever runs now.">Start now</button>
            <button disabled={!!busy} onClick={() => act(j.id, 'remove', 'unqueue')} title="Take it out of the queue. It won't run.">Remove</button>
          </span>
        </div>
      ))}
    </div>
  );
}
