import { useEffect, useRef } from 'react';
import { SlotList } from './Slots.jsx';
import { slotLines } from './runQueue.js';
import { outsideQueue, outsideQueueWords, tabTitle } from './consoleTabs.js';

/**
 * The project's queue as a list, opened from the top bar's "Queue" count: for each slot (see Slots.jsx; with one slot,
 * simply the queue) what runs now, then what waits, in the order it will start. Each waiting job can be moved up or
 * down, put first, moved to another slot, started now or taken out (the same things its card or Console tab offers), and
 * a free slot offers to take the next waiting job. Temporary slots (added for now with "+ New slot") are counted and
 * marked. Under the slots, the Console's jobs that run outside the queue (started with Run or "Start now"), so the
 * Console's "4 running" adds up with what the list shows. `jobs`: every job the page has; `slots`: the project's number of slots (its setting); `tabs`: the Console's tabs (to say "Job 3"); `onShowTab(id)`: opens a job in the Console; `onClose`; `toast`.
 */
export function QueueList({ jobs = [], slots = 1, tabs = [], onShowTab = null, onClose, toast }) {
  const ref = useRef(null);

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

  // (Every slot there is now, temporary ones too.)
  const lines = slotLines(jobs, slots);
  const temporary = lines.filter((l) => l.temporary).length;
  const outside = outsideQueue(tabs, jobs).map((job) => ({ job, tab: tabs.find((t) => (t.runs ?? []).includes(job.id)) ?? null }));
  return (
    <div ref={ref} className="queue-list" role="dialog" aria-label="The queue">
      <p className="menu-heading">
        {lines.length > 1
          ? `The queue, in ${lines.length} slots${temporary ? ` (${temporary} of them temporary)` : ''} that run side by side: within a slot, heavy jobs run one at a time, each starting when the one before it there ends.`
          : 'The queue: heavy commands that run one at a time, each starting when the one before ends.'}
      </p>
      <SlotList jobs={jobs} slots={slots} tabs={tabs} toast={toast} onShowTab={onShowTab} />
      {outside.length > 0 && (
        <div className="queue-outside small">
          <span className="muted">{outsideQueueWords(outside)}</span>
          {outside.map(({ job, tab }) => (
            onShowTab && tab
              ? <button key={job.id} type="button" className="link" onClick={() => { onShowTab(tab.id); onClose(); }} title="Show it in the Console">{tabTitle(tab, jobs)}</button>
              : <span key={job.id}>{tab ? tabTitle(tab, jobs) : job.command}</span>
          ))}
        </div>
      )}
    </div>
  );
}
