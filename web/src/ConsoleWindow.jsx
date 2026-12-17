import { memo, useEffect, useRef, useLayoutEffect, useState } from 'react';
import { Console, RunsIn } from './Console.jsx';
import { Window, useWindow, usePhone } from './Window.jsx';
import { OutputTextControls } from './OutputTextControls.jsx';
import { Resources } from './Resources.jsx';
import { lowMemory } from './resources.js';
import { queueSummary } from './runQueue.js';
import { SlotList, SlotStrip, useQueuePaused } from './Slots.jsx';
import { attachedToChat, besideChatBox, followChatBox, onChatMoving } from './chatPlacement.js';

// The shared Console's own window (see Console.jsx), apart from the chat: opened and closed with the top bar's
// "Console" button, or brought up on the right tab by whatever needs it (a job's line in a chat, "Move to Console", a job
// asking for a password, a web page a job made). It can be moved, resized, folded away and made to fill the page like
// every other window, and remembers where it was put. Until then it sits beside the chat when the chat is open (so it
// doesn't cover it), or on the right of the page, and moves along with the chat while the chat is dragged or resized.
// On a computer the queue's strip sits above the jobs, and the computer's memory and CPU and what jobs run in are folded
// under each job's output ("Technical details", see Console.jsx).
// On a phone or a narrow screen it fills the screen, with a button back, and the jobs come first: the row of tabs and the
// job on show right under the title, and everything else (the queue's slots, "Pause the queue", the computer's memory and
// CPU, what the jobs run in and the text size) in a "Queue and settings" section at the bottom, folded away at first.

// The Console's contents, drawn again only when what they show changes: while the chat is dragged only the window's
// frame moves along, so terminal output isn't redrawn on every movement of the mouse.
const ConsoleContents = memo(Console);

const NARROW_QUERY = '(max-width: 760px)';

/** Whether the page is narrow right now (the Console then fills it, as on a phone). */
function useNarrow() {
  const [on, setOn] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(NARROW_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(NARROW_QUERY);
    if (!mq) return undefined;
    const update = () => setOn(mq.matches);
    update();
    mq.addEventListener?.('change', update);
    return () => mq.removeEventListener?.('change', update);
  }, []);
  return on;
}

/** How far down the page the top bar reaches (it can wrap to two or three rows on a narrow page), or null. */
function topBarBottom() {
  const bar = document.querySelector('.branch-topbar');
  const app = bar?.parentElement;
  if (!bar || !app) return null;
  return Math.round(bar.getBoundingClientRect().bottom - app.getBoundingClientRect().top);
}

/** Where the open chat is drawn now (its box and the area it sits in), or null while it is closed, folded or full. */
function measureChat() {
  const el = document.querySelector('aside.chat:not(.closed):not(.minimised):not(.full):not(.phone)');
  const parent = el?.offsetParent;
  if (!el || !parent) return null;
  return { box: { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight }, W: parent.clientWidth, H: parent.clientHeight };
}

/**
 * The Console window. `tabs`, `order`, `jobs`, `made`, `branches`, `defaultBranch`, `toast`: as for Console. `chatOpen` and `chatBranch`:
 * whether the chat is open and on which branch (a new job runs there by default); `chatPlace` (the chat's placement)
 * changes when the chat is moved, so the Console moves along while it has no place of its own; while the chat is being
 * dragged or resized it says where it is at each movement (tellChatMoving in chatPlacement.js) and the Console follows
 * it live. `look` / `onLook`: a tab it is asked to show (as for Console); `page` / `onPage`: a web page a job made, shown inside the Console.
 * `focus` changes each time something asks for the Console: it unfolds and comes to the top of the other windows. `onClose` closes the window
 * (what runs there goes on).
 * `chats`, `archive`, `onShowChat`: as for Console (each run's link back to the chat its command came from).
 * `resources`: the computer's memory, CPU and graphics card right now, shown as a strip (see Resources.jsx).
 * `slots`: how many slots the project's queue has; under the computer's strip, a strip says how each slot stands, with
 * the full list of what runs and waits in each and any offer to move a waiting job to a free slot (see Slots.jsx).
 */
export function ConsoleWindow({ tabs, order, jobs, made, branches, defaultBranch, toast, chatOpen = false, chatBranch = null, chatPlace = null, look = null, onLook, page = null, onPage, focus = 0, onClose, chats = null, archive = [], onShowChat, resources = null, slots = 1, onChangeEnv = null, envTick = 0 }) {
  const phone = usePhone();
  const narrow = useNarrow();
  // The full list of the queue's slots, shown in place of the jobs (which keep running, only hidden meanwhile).
  const [slotsOpen, setSlotsOpen] = useState(false);
  const [slotAt, setSlotAt] = useState(null); // (the slot whose chip opened the list)
  const [chat, setChat] = useState(null);
  const [below, setBelow] = useState(null); // where the top bar ends, for a narrow page
  const [live, setLive] = useState(null); // where the chat is while it is being dragged or resized
  useEffect(() => onChatMoving(setLive), []);
  // Where the chat is, so the Console can sit beside it (measured again when the chat opens, moves or the page resizes).
  useLayoutEffect(() => {
    const measure = () => {
      setChat(chatOpen ? measureChat() : null);
      setBelow(topBarBottom());
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [chatOpen, chatPlace, focus]);
  const at = chatOpen ? live ?? chat : null;
  // A Console with a place of its own that sits next to the chat stays next to it (keeping its own size) when the chat
  // moves or is resized: how it is attached is worked out when it is put there, or when the chat opens.
  const win = useWindow({ id: 'console', name: 'console', restoreKey: focus });
  const attach = useRef(null);
  const chatNow = useRef(null);
  chatNow.current = chatOpen ? chat : null;
  const hasChat = !!chatNow.current;
  useEffect(() => {
    attach.current = win.box && chatNow.current ? attachedToChat(win.box, chatNow.current.box) : null;
  }, [win.box, hasChat]);
  const small0 = phone || narrow;
  const follow = !small0 && win.box && !win.full && at && attach.current
    ? followChatBox(attach.current, win.box, at.box, at.W, at.H, { w: 260, h: 140 }) : null;
  // Once the chat has been let go, keep the Console's new place too (so it is the same after a reload).
  useEffect(() => {
    if (!chat || !chatOpen || !win.box || !attach.current || small0) return;
    const next = followChatBox(attach.current, win.box, chat.box, chat.W, chat.H, { w: 260, h: 140 });
    if (['x', 'y', 'w', 'h'].some((k) => next[k] !== win.box[k])) win.setBox(next);
  }, [chat]); // eslint-disable-line react-hooks/exhaustive-deps
  const beside = !phone && !narrow && at ? besideChatBox(at.box, at.W, at.H) : null;
  const small = phone || narrow;
  // Escape leaves full screen (Window does this itself only for windows it keeps the state of).
  useEffect(() => {
    if (!win.full || win.minimised) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape' && !document.querySelector('.backdrop:not(.minimised)')) win.setFull(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [win.full, win.minimised]); // eslint-disable-line react-hooks/exhaustive-deps
  // (On a narrow page it fills the page under the top bar, which keeps its buttons, "Console" among them, in sight.)
  const style = beside ? { left: beside.x, top: beside.y, width: beside.w, height: beside.h, right: 'auto', bottom: 'auto' }
    : narrow && !phone && below ? { top: below + 8 } : undefined;
  const strip = (
    <SlotStrip jobs={jobs} slots={slots} tabs={tabs} toast={toast} open={slotsOpen} at={slotAt}
               onOpen={(slot) => { setSlotAt(slot); setSlotsOpen(true); }} onClose={() => setSlotsOpen(false)} />
  );
  return (
    <Window as="aside" className={`console-win${small ? ' narrow' : ''}${slotsOpen ? ' slots-open' : ''}`} win={win} follow={follow} layer="console" restoreKey={focus}
            title="Console" style={style} onClose={onClose} flexBody aria-label="The Console">
      <div className="console-win-head">
        <h2>Console</h2>
        {!small && <OutputTextControls />}
        {small && (
          <button type="button" className="msg-build console-win-back" onClick={onClose}
                  title="Close the Console (what runs there goes on)">
            {chatOpen ? '‹ Back to chat' : '‹ Back to the branches'}
          </button>
        )}
      </div>
      {!small && (
        <>
          <p className="muted small console-win-intro">Jobs from every branch and chat. Run them again here, also on another branch, or start your own.</p>
          {/* (The computer's memory and CPU and what jobs run in are under each job's output, in "Technical details".) */}
          {strip}
        </>
      )}
      {slotsOpen && (
        <div className="slot-pane" role="region" aria-label="The queue's slots">
          {small && (
            <button type="button" className="link small slot-pane-back" onClick={() => setSlotsOpen(false)}>‹ Back to the jobs</button>
          )}
          <SlotList jobs={jobs} slots={slots} tabs={tabs} toast={toast} at={slotAt} onShowTab={(id) => {
            setSlotsOpen(false);
            onLook?.(id);
          }} />
        </div>
      )}
      <ConsoleContents tabs={tabs} order={order} jobs={jobs} made={made} branches={branches} defaultBranch={defaultBranch} branch={chatOpen ? chatBranch : null}
                       look={look} onLook={onLook} one={small} toast={toast} page={page} onPage={onPage}
                       chats={chats} archive={archive} onShowChat={onShowChat} slots={slots} resources={resources} onChangeEnv={onChangeEnv} envTick={envTick} />
      {small && (
        <QueueAndSettings jobs={jobs} slots={slots} resources={resources} onChangeEnv={onChangeEnv} envTick={envTick}>
          {strip}
        </QueueAndSettings>
      )}
    </Window>
  );
}

/**
 * On a phone or a narrow page, under the jobs: "Queue and settings", folded away at first, with how the queue stands in a
 * few words (and a warning when the computer's memory runs low) on its button. Open, it shows the computer's memory,
 * CPU and graphics card, the queue's strip (`children`: its slots, "Pause the queue" and any free slot to use), what the
 * jobs run in, with a way to change it, and the output's text size.
 */
function QueueAndSettings({ jobs, slots, resources, onChangeEnv, envTick, children }) {
  const [open, setOpen] = useState(false);
  const paused = useQueuePaused();
  const low = lowMemory(resources);
  return (
    <section className={`console-more${open ? ' open' : ''}`} aria-label="Queue and settings">
      <button type="button" className="console-more-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}
              title={open ? 'Fold the queue and settings away again' : "The queue's slots, the computer's memory and CPU, what jobs run in and the text size"}>
        <span className="console-more-caret" aria-hidden="true">{open ? '▾' : '▸'}</span>
        <span className="console-more-name">Queue and settings</span>
        <span className={`console-more-state${paused ? ' paused' : ''}`}>{queueSummary(jobs, slots, paused)}</span>
        {low && <span className="console-more-low">⚠ memory low</span>}
      </button>
      {open && (
        <div className="console-more-body">
          <Resources resources={resources} />
          {children}
          {onChangeEnv && <RunsIn onChange={onChangeEnv} again={envTick} />}
          <div className="console-more-text small">
            <span className="muted">Output text</span>
            <OutputTextControls />
          </div>
        </div>
      )}
    </section>
  );
}
