import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, apiUrl, projectIdFromPath } from './api.js';
import { TypeNote } from './ConsoleType.jsx';
import { MadeFiles, QueueButtons } from './ChatRun.jsx';
import { MoveSlot, QueuePausedNotice, SlotChoice, SlotOffers, SlotPicker, useQueuePaused } from './Slots.jsx';
import { newSlotOffer, queueHint, slotLines, slotOf, startNowTitle, startSlot } from './runQueue.js';
import { JobInput, JobOutput } from './JobCard.jsx';
import { JobView, useJobView, ViewSwitch } from './JobTerminal.jsx';
import { canTerminal, usualView } from './jobView.js';
import { codeWarning, jobCard } from './chatRun.js';
import { ConsoleTabRow } from './ConsoleTabRow.jsx';
import { SplitButton, SplitDivider } from './ConsoleSplit.jsx';
import { RerunMenu } from './RerunMenu.jsx';
import { AskButton } from './AskClaude.jsx';
import { DRAFT, DROPPED_FOR, draftLabel, draftRunnable, dropDraft, droppedWords, openDraft, undoDraft } from './runDraft.js';
import { MadeTab } from './MadeCard.jsx';
import { lastRun, madeRuns, runWords } from './made.js';
import { hasMadeFiles } from './otherFiles.js';
import { RemoveAllTabsDialog, RemoveRunDialog, RemoveTabDialog } from './RemoveTab.jsx';
import { ChooseRunDeps, RunDepsLine, UsedTags } from './RunDeps.jsx';
import { rerunDepsWords } from './runDeps.js';
import { EnvLine, JobVars, ProjectVarList, useRunSetup, WillEnvLine } from './RunVars.jsx';
import { ownEnvWords, previewRanWith, rowsBody, rowsFrom } from './runVars.js';
import { ConsoleStatus } from './ConsoleStatus.jsx';
import { rememberTechOpen, runDetailsTitle, runDetailsWords, techOpenAtFirst } from './techDetails.js';
import {
  activate, activeHalf, clampShare, drawnLayout, halfTab, isSplit, loadSplit, marks, MIN_HALF, saveSplit, setShare, settle, setView, showTab,
  shownHalves, split, unsplit,
} from './consoleSplit.js';
import {
  closedTabs, halfTitle, isTerminalTab, openTabs, rerunChoices, runChat, runChatTitle, runWho, tabRuns, tabTitle, terminalChoices, versionTitle, versionWords, branchRemoved, BRANCH_REMOVED, BRANCH_REMOVED_TITLE,
  consoleRemoveRun,
} from './consoleTabs.js';

// The shared Console (see server/consoleTabs.js): one for the whole project, shown in a window of its own (ConsoleWindow.jsx),
// made of jobs from all branches and chats. Each tab is one job: its command, its live output and how it ended, as on a chat's
// card, with the commit of the code it ran on ("main, latest", "fix-parser, commit abc1234, plus unsaved changes").
// "Run again" runs it again on the latest commit of its own branch, "Run again on…" on another branch's (where Claude
// built a fix, say), and "Edit and run again" changes the command first (these sit in the tab's top bar, with Stop); the runs stay in the tab as a history the person can
// switch between. "+ New job" runs a command of the person's own. A job can also go in the project's queue instead
// ("Add to queue", see server/runQueue.js; a ```job block Claude wrote goes there once approved), into the slot the person
// picks when the project has several (see Slots.jsx): its tab then waits, saying its slot and place in the line, with
// "Start now", "Remove from queue" and "Move to slot…", until the queued jobs before it in its slot have ended. "Run
// again" on a job that ran through the queue puts it back in the slot it ran in.
// Each tab is named "Job 3" (its number), as Claude in the chats is told it. Finished tabs can be closed; closed ones are listed
// under "Closed", from where they can be opened again or removed for good. The person can put the tabs in another order
// (ConsoleTabRow.jsx), and "Split" shows two tabs at once, side by side or top and bottom, with one row of tabs for both
// (consoleSplit.js says which tab shows in which half, ConsoleSplit.jsx draws the button and the divider). Everything run here runs without the chat's approval step, as
// the person typed or confirmed it themselves, and Claude in every chat can see it. A tab can also hold files Claude made for
// the person (a deck, say; see MadeCard.jsx): there "Ask for a change" takes the place of running something again.
// Under the row of tabs a thin status line (ConsoleStatus.jsx) shows what is the same for every job: the computer's load
// and the Python environment the project's jobs run in.

/** The time now, ticking every second while `on`. */
function useNow(on) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

/**
 * What "Run again" on Console tab `tabId` would use from other projects (see Chats.rerunPlan): { choice, deps, missing },
 * asked for while `on` (nothing runs in the tab), again when its latest run (`runId`), the person's pick (`pick`, the whole
 * choice for the next run, null for the last run's) changes, and when the window gets the focus back (a branch may
 * have been deleted in the other project meanwhile). `refresh()` asks again now. null until known.
 */
function useRerunPlan(tabId, runId, branch, pick, on) {
  const [plan, setPlan] = useState(null);
  const [n, setN] = useState(0);
  const key = JSON.stringify(pick ?? null);
  useEffect(() => {
    if (!on) return undefined;
    const again = () => setN((x) => x + 1);
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, [on]);
  useEffect(() => {
    if (!on || !tabId || !runId) {
      setPlan(null);
      return undefined;
    }
    let live = true;
    api(`/api/console/tabs/${encodeURIComponent(tabId)}/rerun-plan`, { branch, deps: pick ?? null })
      .then((res) => live && setPlan(res))
      .catch(() => live && setPlan(null));
    return () => {
      live = false;
    };
    // (`key` stands for `pick`.)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, runId, branch, key, on, n]);
  return [plan, () => setN((x) => x + 1)];
}

/** The size of the element `ref` is on, kept up to date (the last one seen while it isn't drawn, as in a folded window). */
function useSize(ref) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w && h) setSize((was) => (was.w === w && was.h === h ? was : { w, h }));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [ref]);
  return size;
}

/**
 * What the Console shows in its halves (see consoleSplit.js), remembered in this browser for this project: the state,
 * in line with the open tabs, and `change(fn)`, which makes the next one from it.
 */
function useSplit(tabs) {
  const [project] = useState(() => projectIdFromPath());
  const [kept, setKept] = useState(() => loadSplit(project));
  const now = useRef(tabs);
  now.current = tabs;
  const state = settle(kept, tabs);
  useLayoutEffect(() => {
    if (state !== kept) setKept(state);
  });
  useEffect(() => saveSplit(project, state), [project, state]);
  return [state, (fn) => setKept((s) => fn(settle(s, now.current), now.current))];
}

/**
 * The Console: a row of tabs (one per job, open ones only), "+ New job", "Closed" and "Split", and the tab on show below,
 * or two of them in halves. One half is the active one (the last one clicked or typed in): tabs, the New job form and the
 * closed list open there, and the other half stays as it is.
 * `made`: the files Claude made for the person, some of which are tabs (see MadeCard.jsx).
 * `tabs`: every tab (see server/consoleTabs.js); `order`: the ids of the open ones in the order they are shown; `jobs`: every job the page has; `branches`, `defaultBranch`: to say
 * which commit each run was on and to pick a branch; `branch`: the chat's branch, where a new job runs by default.
 * `branch` may be null (no chat open): a new job then runs on the main line by default.
 * `look`: a tab the Console is asked to show, if any (its id, or { tab, run } to show one of its runs rather than its latest,
 * as from a commit's list of runs in the picture; `onLook(null)` says it has been taken up); `page` (`onPage(page)`): a
 * web page a job made, shown over the Console's view, both halves. `one`: no room for two halves (a phone, or a page so
 * narrow that the Console fills it): only the active half shows, and a split is kept for when there is room again.
 * `chats` (the open chats by branch) and `archive` (the closed ones): to say which chat each run came from; clicking that
 * calls `onShowChat(where)` (see runChat in consoleTabs.js), which opens the chat at the message with its command.
 * `slots`: how many slots the project's queue has (a slot is picked when adding a job to the queue, see Slots.jsx), and
 * `resources`, the computer's memory, CPU and graphics card right now, shown beside that choice and, with what the
 * project's jobs run in (`onChangeEnv` changes it, `envTick` says it changed), in the status line under the tabs (see
 * ConsoleStatus.jsx), shorter on a phone (`one`).
 */
export function Console({ tabs = [], order = null, jobs: commands = [], made = [], branches = [], defaultBranch = null, branch = null, look = null, onLook, one = false, toast, page = null, onPage, chats = null, archive = [], onShowChat, onAsk = null, slots = 1, resources = null, onChangeEnv = null, envTick = 0 }) {
  const [state, change] = useSplit(tabs);
  // (The runs of files Claude made go with the jobs, so a tab with those is named and marked as any other.)
  const jobs = useMemo(() => [...commands, ...madeRuns(made)], [commands, made]);
  const [live, setLive] = useState(null); // the first half's share while the divider is dragged
  // The closed tab being removed, as it was: its window stays to say how it went, also once the tab (or the list) is gone.
  const [removing, setRemoving] = useState(null); // { tab, title, runs }
  // "Make a job from a command here" on a terminal's tab: the New job form, filled in ({ command, branch, n }).
  const [draft, setDraft] = useState(null);
  // "+ Terminal" (its branch picker is a view of its own, 'terminal'): a terminal being started, and why it couldn't be.
  const [opening, setOpening] = useState(false);
  const [termError, setTermError] = useState(null);
  const area = useRef(null);
  const size = useSize(area);
  const open = openTabs(tabs, order);
  const closed = closedTabs(tabs);
  // (Asked to show a tab: in the active half, back from the form or the closed list; with a run, that run is picked in it
  // once its tab shows, see TabView's `ask`.)
  const [asked, setAsked] = useState(null); // { tab, run }
  useEffect(() => {
    if (!look) return;
    const id = typeof look === 'object' ? look.tab : look;
    change((s, now) => showTab(s, id, now));
    setAsked(typeof look === 'object' && look.run ? { tab: id, run: look.run } : null);
    onLook?.(null);
  }, [look]);
  const pick = (id) => change((s, now) => showTab(s, id, now));
  // A terminal on `on` (picked in TerminalPicker; the chat's branch, else the main line, when none is given), shown in the
  // active half.
  const openTerminal = async (on) => {
    if (opening) return null;
    setOpening(true);
    setTermError(null);
    try {
      const res = await api('/api/console/terminals', { branch: on || branch || defaultBranch || '' });
      change((s, now) => showTab(setView(s, 'tab', s.active), res.tab.id, now, s.active));
      return res;
    } catch (err) {
      setTermError(err.message);
      return null;
    } finally {
      setOpening(false);
    }
  };
  // (A tab just made, or opened again, from half `key`: it shows there, also once the person went on in the other half.)
  const showIn = (key, id) => change((s, now) => showTab(setView(s, 'tab', key), id, now, key));
  const on = shownHalves(state, one);
  const two = on.length > 1;
  const mark = marks(state, tabs, one);
  const view = (on.find((h) => h.key === state.active) ?? on[0]).view;
  const layout = drawnLayout(state, size.w);
  const total = layout === 'side' ? size.w : size.h;
  const share = clampShare(live ?? state.sizes[layout], total, MIN_HALF[layout]);

  // (A command typed in a terminal: the usual New job form, filled in with it and the terminal's branch, in that half. The
  // same function every time, so tabs aren't drawn again for it.)
  const changeNow = useRef(change);
  changeNow.current = change;
  const [makeJob] = useState(() => (command, on, key) => {
    setDraft({ command, branch: on, n: Date.now() });
    changeNow.current((s) => setView(s, 'new', key));
  });

  const drawHalf = (h, i) => {
    const shown = halfTab(state, h, tabs);
    const active = h.key === state.active;
    const grow = i === 0 ? share : 1 - share;
    const name = layout === 'side' ? ['Left half', 'Right half'][i] : ['Top half', 'Bottom half'][i];
    const use = () => change((s) => activate(s, h.key));
    return (
      <div key={h.key} className={`console-half${!on.includes(h) ? ' away' : !two ? '' : active ? ' active' : ' other'}`}
           style={two ? { flex: `${grow} 1 0px` } : undefined}
           role={two ? 'group' : undefined} aria-label={two ? `${name}${active ? ' (tabs open here)' : ''}` : undefined}
           onPointerDownCapture={use} onFocusCapture={use}>
        {h.view === 'new' && (
          <NewJob key={draft?.n ?? 'new'} branches={branches} defaultBranch={defaultBranch} branch={draft?.branch ?? branch} command={draft?.command ?? ''} jobs={commands} slots={slots} resources={resources} tabs={tabs}
                  onStarted={(tab) => {
                    setDraft(null);
                    showIn(h.key, tab.id);
                  }}
                  onCancel={open.length ? () => {
                    setDraft(null);
                    change((s) => setView(s, 'tab', h.key));
                  } : null} />
        )}
        {h.view === 'terminal' && (
          <section className="console-tab console-terminal-new" aria-label="New terminal">
            <h3 className="small">New terminal</h3>
            <p className="muted small">
              Your own shell, in the folder of the branch you pick, with the same setup its jobs get. It opens right away,
              never in the queue.
            </p>
            <TerminalPicker branch={branch} branches={branches} defaultBranch={defaultBranch} opening={opening}
                            onOpen={openTerminal} onCancel={() => {
                              setTermError(null);
                              change((s) => setView(s, 'tab', h.key));
                            }} />
            {termError && (
              <p className="error small console-term-error" role="alert">
                {termError}{' '}<button type="button" className="link small" onClick={() => setTermError(null)}>OK</button>
              </p>
            )}
          </section>
        )}
        {h.view === 'closed' && <ClosedList tabs={closed} jobs={jobs} made={made} branches={branches} toast={toast} onOpened={(t) => showIn(h.key, t.id)}
                                             onRemove={(t) => setRemoving({ tab: t, title: tabTitle(t, jobs), runs: tabRuns(t, jobs).length, files: !!t.made })} />}
        {h.view === 'tab' && !shown && !isSplit(state) && (
          <div className="console-empty muted small">
            <p>Nothing in the Console yet.</p>
            <p>
              It is one for the whole project, with jobs from every branch and chat. Keep a finished command from a chat
              here (“Keep as a job” on its card), ask Claude for a job, or start one of your own with “+ New job”.
              Here you can run a job again, on the latest commit of its branch or of another one, and compare the runs.
            </p>
          </div>
        )}
        {h.view === 'tab' && !shown && isSplit(state) && (
          <div className="console-tab console-empty console-pick muted small">
            <p>Nothing here yet. Click a tab above to show it in this half, or start a job with “+ New job”.</p>
          </div>
        )}
        {h.view === 'tab' && shown?.made && <MadeTab key={shown.id} tab={shown} d={made.find((d) => d.id === shown.made) ?? null} />}
        {h.view === 'tab' && shown && !shown.made && (
          <TabContents key={shown.id} tab={shown} half={two} jobs={jobs} branches={branches} defaultBranch={defaultBranch} onPage={onPage} slots={slots} resources={resources} tabs={tabs}
                   chats={chats} archive={archive} onShowChat={onShowChat} onAsk={onAsk} halfKey={h.key} onMakeJob={makeJob}
                   ask={asked?.tab === shown.id ? asked.run : null} onAsked={setAsked} />
        )}
      </div>
    );
  };
  // (Each half keeps its key and its place in this list however they are laid out, so the page never builds one anew:
  // its output goes on, and what was typed stays. One that isn't shown for lack of room is only hidden.)
  const halves = state.halves.map(drawHalf);
  if (two) {
    halves.splice(1, 0, <SplitDivider key="divider" layout={layout} share={share} onLive={setLive}
                                      onShare={(v) => change((s) => setShare(s, layout, v))} />);
  }
  return (
    <div className="console-body">
      <div className="term-bar">
        <ConsoleTabRow tabs={open} jobs={jobs} active={mark.active} other={mark.other} onPick={pick} toast={toast} />
        {/* (Always after the tabs and in sight, however many there are.) */}
        <div className="term-after">
          <button type="button" className={`term-add${view === 'new' ? ' active' : ''}`} onClick={() => {
            setDraft(null);
            change((s) => setView(s, 'new'));
          }}
                  title="Run a command of your own, on the branch you choose">+ New job</button>
          <button type="button" className={`term-add term-add-terminal${view === 'terminal' ? ' active' : ''}`} disabled={opening}
                  onClick={() => {
                    setTermError(null);
                    change((s) => setView(s, activeHalf(s).view === 'terminal' ? 'tab' : 'terminal'));
                  }} aria-pressed={view === 'terminal'}
                  title="Open a terminal of your own (your usual shell). It first asks which branch's folder to open it in, with the same setup jobs there get. It starts at once, never in the queue.">
            {opening ? 'Opening…' : '+ Terminal'}
          </button>
          {closed.length > 0 && (
            <button type="button" className={`term-add${view === 'closed' ? ' active' : ''}`}
                    onClick={() => change((s) => setView(s, activeHalf(s).view === 'closed' ? 'tab' : 'closed'))}
                    title="The jobs you closed: open one again">Closed ({closed.length})</button>
          )}
          {!one && (open.length > 0 || isSplit(state)) && (
            <SplitButton layout={isSplit(state) ? state.layout : null} squeezed={isSplit(state) && layout !== state.layout}
                         onSplit={(l) => change((s, now) => split(s, l, now))} onUnsplit={() => change(unsplit)} />
          )}
        </div>
      </div>
      {/* The computer's load and what the project's jobs run in: the same for every job, so in sight whatever tab is on
          show (a shorter line on a phone, where the job comes right under it). */}
      <ConsoleStatus resources={resources} short={one} onChangeEnv={onChangeEnv} envTick={envTick} />
      <div className="console-view">
        <div ref={area} className={`console-halves ${two ? layout : 'single'}`}>{halves}</div>
        {page && <BrowserPane page={page} onClose={() => onPage?.(null)} />}
      </div>
      {removing && createPortal(<RemoveTabDialog key={removing.tab.id} {...removing} onClose={() => setRemoving(null)} />, document.body)}
    </div>
  );
}

/**
 * One tab: a top bar with how the run on show stands and its buttons (Stop while it runs; Run again, Run again on…,
 * Edit and run again and Close once nothing runs; Expand, which lets the output fill the Console, or its own half of it), its runs as a history
 * (run 1, run 2, …, the latest on show unless the person picked another), and for the run on show its command, the
 * commit it ran on, who started it (for one from a chat, a link back to that chat's message, see RunWho), what it ran
 * in (see RanIn) and the variables set for it only (the amber "Variables" line, as on a chat's card), its live
 * output (as a log or its live terminal screen, see ViewSwitch), the answer box when it waits for one (see JobInput)
 * and what it made. `half`: it is in one half of a split Console. `ask`: a run the person asked to see (from a commit's
 * list in the picture): it is put on show, and `onAsked(null)` says so.
 */
function TabView({ tab, half = false, jobs, branches, defaultBranch, onPage, chats, archive, onShowChat, onAsk = null, slots = 1, resources = null, tabs = [], halfKey = null, onMakeJob = null, ask = null, onAsked = null }) {
  const runs = tabRuns(tab, jobs);
  const latest = runs.at(-1) ?? null;
  // (The run on show: its id, null for the latest, or DRAFT for the next run's setup, see runDraft.js.)
  const [picked, setPicked] = useState(null);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  // The next run's setup, in a draft "Run N+1 (new)" tab of the row of runs, once "Run again on another branch…", "Edit
  // and run again…", or "Run again" with several slots was picked: `{ way, branch, back, key }` (see openDraft).
  const [draft, setDraft] = useState(null);
  const [startingIn, setStartingIn] = useState(null);
  const [removingRun, setRemovingRun] = useState(false); // "Remove run…" asks first
  // (A new run shows at once: the draft it was set up in, if any, has become it.)
  const count = runs.length;
  const seen = useRef(count);
  useEffect(() => {
    if (count > seen.current) {
      setPicked(null);
      setDraft(null);
    }
    seen.current = count;
  }, [count]);
  useEffect(() => {
    if (!ask) return;
    setPicked(ask);
    setExpanded(false);
    onAsked?.(null);
  }, [ask]);
  const run = runs.find((j) => j.id === picked) ?? latest;
  // (A run waiting in the queue counts as going on: nothing else can start in the tab meanwhile.)
  const running = runs.some((j) => j.status === 'running' || j.status === 'queued');
  // (The draft tab on show: only its setup, none of an old run's output. A dropped one, after Cancel, is not a tab any
  // more: it is only kept hidden for "Undo".)
  const dropped = !!draft?.dropped && !running;
  const drafting = !!draft && !draft.dropped && !running;
  const onDraft = drafting && picked === DRAFT;
  const queued = run?.status === 'queued';
  const now = useNow(run?.status === 'running');
  // (Its plain log or live screen, see ViewSwitch.)
  const [view] = useJobView(run?.id, usualView(run));
  // (Whether the person paused the queue: a waiting run then says so, and starts only once it is resumed.)
  const paused = useQueuePaused();
  // Which branches of other projects the next run uses: the latest run's (see Chats.rerun), unless the person picks
  // others here (`depPick`, the whole choice). When one of them is gone from its project, the Console says so and
  // offers the picker (`fixing`) before anything runs.
  const [depPick, setDepPick] = useState(null);
  const [fixing, setFixing] = useState(false);
  const [plan, refreshPlan] = useRerunPlan(tab.id, latest?.id, latest?.branch, depPick, !running && !!latest && !latest.terminal);
  const missing = plan?.missing?.length ?? 0;
  useEffect(() => {
    setDepPick(null);
    setFixing(false);
  }, [latest?.id]);
  useEffect(() => {
    if (missing) setFixing(true);
  }, [missing]);
  if (!run) return <div className="console-empty muted small">This tab's runs aren't kept any more.</div>;
  // (A terminal, the person's own shell: a tab of its own kind, see TerminalTab.)
  if (run.terminal) return <TerminalTab tab={tab} run={run} half={half} branches={branches} onPage={onPage} onMakeJob={onMakeJob ? (command, on) => onMakeJob(command, on, halfKey) : null} />;
  const at = runs.indexOf(run);
  // (Once it has ended there is only the Log: the terminal screen would just repeat it.)
  const showTerm = run.status === 'running' && view === 'terminal' && canTerminal(run);
  const card = jobCard(run, run, now, jobs, paused, showTerm);
  const act = async (what, path, body = {}) => {
    setBusy(what);
    setError(null);
    try {
      return await api(path, body);
    } catch (err) {
      setError(err.message);
      return null;
    } finally {
      setBusy(null);
    }
  };
  const rerun = (body = {}) => act('rerun', `/api/console/tabs/${encodeURIComponent(tab.id)}/rerun`, body);
  // (With several slots, or when a temporary one can be added, a run again asks which slot first, with the slot rows of a
  // job's card in the chat; with a single slot it runs at once.)
  const pickSlot = slotLines(jobs, slots).length > 1 || !!newSlotOffer(jobs, slots);
  // (Sets up the next run in the draft tab and puts it on show; the same way again shows the draft as it was left.)
  const setUp = (way, branch = null) => {
    setDraft((d) => openDraft(d, { way, branch }, picked));
    setPicked(DRAFT);
    setExpanded(false);
    setError(null);
  };
  // (Cancel: the draft tab goes, and the run on show before comes back, with a line saying the setup was dropped and
  // "Undo", see DroppedDraft.)
  const cancelDraft = () => {
    setPicked(draft?.back ?? null);
    setDraft(dropDraft);
    setError(null);
  };
  const undoCancel = () => {
    setDraft(undoDraft);
    setPicked(DRAFT);
    setExpanded(false);
  };
  // (The person's pick of other projects' branches goes with it; without one the server keeps the latest run's.)
  const withPick = (body) => (depPick && body.deps === undefined ? { ...body, deps: depPick } : body);
  // (Refused by the server when a branch it would use is gone: the plan is asked again, so the picker shows.)
  const rerunPicked = async (body) => {
    const ok = await rerun(withPick(body));
    if (!ok) refreshPlan();
    return ok;
  };
  const runAgain = (branch) => {
    if (missing) {
      setFixing(true);
      setError(rerunDepsWords(plan.deps) || 'A branch of another project it used is gone: pick which version to use first.');
      return null;
    }
    return pickSlot ? setUp('slots', branch) : rerunPicked({ branch });
  };
  // (Starts the drafted run; once it has, the new run takes the draft's place in the row of runs.)
  const startDraft = async (body) => {
    const ok = await rerunPicked(body);
    if (ok) {
      setDraft(null);
      setPicked(null);
    }
    return ok;
  };
  const depsWords = rerunDepsWords(plan?.deps);
  const stopping = run.status === 'running' && run.stopping;
  // (A job that ran through the queue goes back into it when run again, in the slot it ran in, see Chats.rerun; one in a
  // slot that has since been taken away goes to the default one.)
  const backTo = latest?.queuedAt ? (slotOf(latest) <= slots ? slotOf(latest) : startSlot(jobs, slots)) : null;
  // (The tab outlives its branch: it can't run on it again, only on another branch.)
  const gone = branchRemoved(latest, branches);
  const removable = running ? null : consoleRemoveRun(tab, run, jobs);
  return (
    <section className={`console-tab${expanded ? ' expanded' : ''}${queued ? ' waiting' : ''}`} aria-label={`Job ${tab.n}`}>
      {/* (In a split Console each half says which job and run it shows, as the tabs above can't for two at once.) */}
      {half && <HalfTitle title={halfTitle(tab, jobs, { run, draft: onDraft ? draftLabel(count) : null })} />}
      {/* The top bar: how the run on show stands and everything to do with it, in one place however much it printed. */}
      <div className="console-run-top">
        <span className="msg-run-label">{onDraft ? `${draftLabel(count)}:` : runs.length > 1 ? `Run ${at + 1}${run === latest ? ' (latest)' : ''}:` : card.label}</span>
        {onDraft && <span className="msg-run-state small muted">not started yet</span>}
        {!onDraft && card.state && (
          <span className={`msg-run-state small${run.status === 'running' ? ' live' : ''}${queued ? ' queued' : ''}`}>
            {run.status === 'running' && <span className="spinner" />}
            {card.state}
          </span>
        )}
        {!running && gone && (
          <span className="muted small console-gone-note" title={BRANCH_REMOVED_TITLE}>Its branch was removed, so it can only run on another branch.</span>
        )}
        <span className="msg-task-buttons console-buttons">
          {queued && (
            <QueueButtons inline busy={busy}
                          onStart={() => act('start-now', `/api/chat-jobs/${encodeURIComponent(run.id)}/start-now`)}
                          onRemove={() => act('unqueue', `/api/chat-jobs/${encodeURIComponent(run.id)}/unqueue`)} />
          )}
          {queued && <MoveSlot job={run} jobs={jobs} slots={slots} tabs={tabs} disabled={!!busy} onError={setError} />}
          {run.status === 'running' && !stopping && (
            <button className="msg-build stop-btn" disabled={!!busy} onClick={() => act('stop', `/api/chat-jobs/${encodeURIComponent(run.id)}/stop`)}
                    title="Ask it to stop, as Ctrl+C would. It may take a while to finish up.">{busy === 'stop' ? 'Stopping…' : 'Stop'}</button>
          )}
          {stopping && (
            <button className="msg-build force-stop-btn" disabled={!!busy} onClick={() => act('force', `/api/chat-jobs/${encodeURIComponent(run.id)}/force`)}
                    title="End the process at once, without letting it finish up (like kill -9). What it printed so far is kept in its log.">{busy === 'force' ? 'Ending…' : 'Force stop'}</button>
          )}
          {!running && (
            <>
              {/* (One "Run again": the button runs it again as it was; its ▾ lists every way, each saying how it differs.) */}
              <RerunMenu branch={latest.branch} gone={gone} disabled={!!busy} editing={drafting && draft.way === 'edit'}
                         label={busy === 'rerun' && !pickSlot ? 'Starting…' : 'Run again'}
                         expanded={pickSlot ? onDraft && draft.way === 'slots' && draft.branch === latest.branch : undefined}
                         title={`${pickSlot
                           ? `Run ${latest.command} again, on the latest commit of ${latest.branch}: pick the slot it goes into${backTo ? `, usually slot ${backTo}, where it ran` : ''}.`
                           : `Run ${latest.command} again, on the latest commit of ${latest.branch}.`}${depsWords ? ` ${depsWords}` : ''}`}
                         sameHint={depsWords}
                         onPick={(way) => (way === 'same' ? runAgain(latest.branch) : setUp(way))} />
              <button className="msg-build" disabled={!!busy} onClick={() => act('close', `/api/console/tabs/${encodeURIComponent(tab.id)}/close`)}
                      title="Close this tab. It is kept under Closed, from where you can open it again; removing it there deletes it for good.">Close tab</button>
              {removable && !onDraft && (
                <button type="button" className="msg-build danger console-remove-run" disabled={!!busy} onClick={() => setRemovingRun(true)}
                        title="Remove this run and its saved output for good; the job's other runs stay. Files it made stay.">Remove run…</button>
              )}
            </>
          )}
          {/* (About the run on show: the main button when it went wrong. Not for one still waiting in the queue.) */}
          {!onDraft && !queued && (
            <AskButton run={run} runN={at + 1} tab={tab} runs={runs} branches={branches} defaultBranch={defaultBranch} onAsk={onAsk} />
          )}
          {/* (The draft tab has no output to expand.) */}
          {!onDraft && (
            <span className="console-view-buttons">
              {run.status === 'running' && <ViewSwitch job={run} />}
              <RunLogDownload tab={tab} run={run} n={at + 1} />
              <button className="link small console-expand" onClick={() => setExpanded((x) => !x)} aria-pressed={expanded}
                      title={expanded ? 'Show the output at its usual size again, with the details' : 'Let the output fill the Console (or this half of it)'}>
                {expanded ? 'Shrink' : 'Expand'}
              </button>
            </span>
          )}
        </span>
      </div>
      {error && <span className="error small">{error}</span>}
      {/* (A branch of another project the next run would use is gone: which versions it uses, to pick another first.) */}
      {!running && fixing && !onDraft && latest && !gone && (
        <ChooseRunDeps branch={latest.branch} choice={depPick ?? plan?.choice ?? null} onChoice={(c) => { setDepPick(c ?? {}); setError(null); }}
                       disabled={!!busy} className="console-rerun-deps" heading={<span className="small muted">Run again uses:</span>} />
      )}
      {removingRun && removable && createPortal(<RemoveRunDialog key={run.id} {...removable} onClose={() => { setRemovingRun(false); setPicked(null); }} />, document.body)}
      {queued && <SlotOffers jobs={jobs} slots={slots} tabs={tabs} only={run.id} onError={setError} />}
      {!expanded && (runs.length > 1 || drafting) && (
        <div className="console-runs" role="tablist" aria-label="Runs of this job">
          {runs.map((j, i) => (
            <button key={j.id} type="button" role="tab" aria-selected={!onDraft && j === run} className={`console-run-pick ${jobCard(j, j, now, jobs, paused).tone}${!onDraft && j === run ? ' active' : ''}`}
                    onClick={() => setPicked(j.id)} title={`${j.command}\n${versionWords(j, branches)}${runEnvTitle(j)}`}>
              Run {i + 1}{j.status === 'running' && <span className="spinner" />}
            </button>
          ))}
          {/* (The next run, set up but not started: an older run can be looked at meanwhile, and the draft comes back as it was left.) */}
          {drafting && (
            <button type="button" role="tab" aria-selected={onDraft} className={`console-run-pick draft${onDraft ? ' active' : ''}`}
                    onClick={() => setPicked(DRAFT)} title="The next run, not started yet: its command, branch, variables and slot">
              {draftLabel(count)}
            </button>
          )}
        </div>
      )}
      {dropped && !expanded && <DroppedDraft count={count} onUndo={undoCancel} onGone={() => setDraft(null)} />}
      {/* (Kept while an older run is on show, only hidden, so what was typed or picked in it stays; also once dropped, for "Undo".) */}
      {(drafting || dropped) && (
        <RunDraft key={draft.key} draft={draft} shown={onDraft} latest={latest} gone={gone} branches={branches} defaultBranch={defaultBranch}
                  pickSlot={pickSlot} jobs={jobs} slots={slots} tabs={tabs} resources={resources} backTo={backTo}
                  busy={busy} startingIn={startingIn} onStartIn={setStartingIn} label={draftLabel(count)}
                  depChoice={depPick ?? plan?.choice ?? null} onDepChoice={(c) => setDepPick(c ?? {})}
                  onBranch={(b) => setDraft((d) => d && { ...d, branch: b })} onStart={startDraft} onCancel={cancelDraft} />
      )}
      {!expanded && !onDraft && (
        <div className="console-run-head">
          <code className="msg-run-command">{run.command}</code>
          <span className="console-version small" title={versionTitle(run, branches)}>
            {queued ? <>Will run on <b>{run.branch}</b></> : <>On <b>{versionWords(run, branches, { quiet: true }) || 'an unknown commit'}</b></>}
            {branchRemoved(run, branches) && <> <span className="console-branch-gone" title={BRANCH_REMOVED_TITLE}>({BRANCH_REMOVED})</span></>}
            {' · '}<RunWho run={run} chats={chats} archive={archive} onShowChat={onShowChat} />
            <RanIn run={run} queued={queued} />
          </span>
          {/* "Variables: CUDA_VISIBLE_DEVICES= …": those set for this run only, as on a chat's card, never folded away. */}
          {queued ? <WillEnvLine own={rowsFrom(run.jobVars)} /> : <EnvLine ran={run.ranWith} />}
          {!queued && <UsedTags deps={run.deps} />}
          <TypeNote type={run.type} when={queued ? 'will' : run.status === 'running' ? 'now' : 'was'} />
          {codeWarning(run) && <span className="msg-run-warning small">{codeWarning(run)}</span>}
          {run.depWarning && <span className="msg-run-warning small">{run.depWarning}</span>}
        </div>
      )}
      {onDraft ? null : queued ? (
        <p className="console-empty muted small">
          {paused
            ? <>It hasn't started yet: it waits (queue paused) in {slotLines(jobs, slots).length > 1 ? `slot ${slotOf(run)} of ` : ''}the project's
              queue, which you paused, so nothing new starts from it. Once you resume the queue it starts by itself, on the
              latest commit of {run.branch}, when its turn comes. “Start now” lets just this one through.</>
            : slotLines(jobs, slots).length > 1
            ? <>It hasn't started yet: it waits in slot {slotOf(run)} of the project's queue, where jobs run one at a time.
              It starts by itself, on the latest commit of {run.branch}, once the jobs before it in slot {slotOf(run)} have ended.</>
            : <>It hasn't started yet: it waits in the project's queue, where heavy commands run one at a time. It starts by
              itself, on the latest commit of {run.branch}, once the queued jobs before it have ended.</>}
        </p>
      ) : (
        <div className={`job-card console-job${run.status === 'running' ? ' live' : ''}${showTerm ? ' terminal' : ''}`}>
          <JobView job={run} jobId={run.id} running={run.status === 'running'} fill={expanded} logOnly={run.status !== 'running'}>
            <JobOutput key={run.id} jobId={run.id} running={run.status === 'running'} fill={expanded} half={half} />
          </JobView>
          {run.status === 'running' && <JobInput job={run} quiet={view === 'terminal'} />}
          {!expanded && run.status !== 'running' && hasMadeFiles(run) && <MadeFiles jobId={run.id} pictures={run.pictures} others={run.otherFiles} more={run.otherFilesMore} stopped={run.madeFilesStopped} outside={run.outsidePictures} outsideMore={run.outsideMore} madeIn={run.madeIn} onPage={onPage} />}
        </div>
      )}
      {/* (The variables it got from the project and the other projects it used: folded away under the output.) */}
      {!expanded && !onDraft && <RunDetails run={run} queued={queued} />}
    </section>
  );
}

/**
 * What the run on show (`run`; `queued`: it hasn't started, so what it will run in, from the project's setup now) ran
 * in, such as conda environment “fit”, as a small label at the end of its commit line; nothing when the project has
 * none set.
 */
export function RanIn({ run, queued = false }) {
  const setup = useRunSetup();
  const base = queued ? previewRanWith(setup?.env, setup?.vars).env : run.ranWith?.env;
  if (!base) return null;
  const env = !queued && run.ranWith?.overlay ? `${base} + this branch’s own packages` : base;
  return (
    <span className="console-ran-in" title={`${queued ? 'It will run' : 'It ran'} in the project's Python environment: ${env}`}>{env}</span>
  );
}

/**
 * "What it ran with", folded away under a job's or terminal's output (open or folded as the person left it last, in this
 * browser): every variable the run on show got (`run`; `queued`: it hasn't started, so those it will get, from the
 * project's setup now, with its own), its own and the project's together in one list, and which branch of each other
 * project it used. A variable the job set in place of the project's value shows the project's value struck through and
 * then the job's. (The run's own are also on their own amber line above the output, so they are not missed.) Nothing
 * when there is neither.
 */
function RunDetails({ run, queued = false }) {
  const setup = useRunSetup();
  const [open, setOpen] = useState(techOpenAtFirst);
  const ran = queued ? (setup ? previewRanWith(setup.env, setup.vars, rowsFrom(run.jobVars)) : null) : run.ranWith;
  const all = ran?.vars ?? [];
  const vars = all.length;
  const own = all.filter((v) => v.from === 'job').length;
  const overridden = all.filter((v) => v.from === 'job' && v.replaced).length;
  const deps = run.deps?.length ?? 0;
  if (!vars && !deps) return null;
  return (
    <details className="console-tech small" open={open}
             onToggle={(e) => {
               const now = e.currentTarget.open;
               setOpen(now);
               rememberTechOpen(now);
             }}>
      <summary title={runDetailsTitle({ overridden, will: queued })}>
        <span className="console-tech-name">{queued ? 'What it will run with' : 'What it ran with'}</span>
        <span className="console-tech-what"> · {runDetailsWords({ vars, own, overridden, deps, will: queued })}</span>
      </summary>
      {open && (
        <div className="console-tech-body">
          {vars > 0 && <ProjectVarList ran={ran} />}
          <RunDepsLine deps={run.deps} ran={!queued} />
        </div>
      )}
    </details>
  );
}

// (Drawn again only when what it shows changes, so moving the divider between two halves doesn't redraw their outputs.)
const TabContents = memo(TabView);

/**
 * "Download this run's log as a text file": an icon button in the log view's bar. The server sends the whole saved output
 * of run `n` of `tab` as plain text (see server/runLog.js). Disabled, with hover text saying so, when its output file is gone.
 */
function RunLogDownload({ tab, run, n }) {
  const url = apiUrl(`/api/console/tabs/${encodeURIComponent(tab.id)}/runs/${n}/log`);
  const [kept, setKept] = useState(true);
  useEffect(() => {
    let gone = false;
    setKept(true);
    fetch(url, { method: 'HEAD' }).then((r) => !gone && setKept(r.status !== 404), () => {});
    return () => { gone = true; };
  }, [url, run.id]);
  return (
    <a className={`link small console-download${kept ? '' : ' disabled'}`} href={kept ? url : undefined} download role="button"
       aria-disabled={!kept} aria-label={kept ? 'Download this run\'s log as a text file' : 'No log to download: this run\'s output isn\'t kept any more'}
       title={kept ? (run.status === 'running' ? 'Download this run\'s log as a text file (the output so far)' : 'Download this run\'s log as a text file')
         : 'The output of this run isn\'t kept any more, so there is no log to download'}>
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M8 2v8M4.5 6.8 8 10.3l3.5-3.5M3 13.5h10" />
      </svg>
    </a>
  );
}

/**
 * "+ Terminal" asks first which branch's folder to open the terminal in, in a view of its own ("New terminal", in place
 * of the tab on show, as the New job form is, so it never reads as part of another job): the same branches as the New
 * job form (see terminalChoices), starting on the one it used to open on (the chat's branch, else the main line), so
 * Enter or one "Open" keeps the quick path. `onOpen(branch)` opens it (its tab then shows); Cancel or Escape goes back
 * to the tab. `opening`: one is being started.
 */
function TerminalPicker({ branch, branches, defaultBranch, opening = false, onOpen, onCancel }) {
  const [{ choices, start }] = useState(() => terminalChoices(branch, branches, defaultBranch));
  const [on, setOn] = useState(start);
  const box = useRef(null);
  // (Open is focused, so Enter opens it at once; in sight on a phone, where it may come up below the screen's edge.)
  useEffect(() => {
    box.current?.querySelector('.terminal-pick-open')?.focus();
    box.current?.scrollIntoView?.({ block: 'nearest' });
  }, []);
  const go = (e) => {
    e?.preventDefault();
    if (on && !opening) onOpen(on);
  };
  return (
    <form ref={box} className="terminal-pick" aria-label="Open a terminal" onSubmit={go}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              onCancel();
            } else if (e.key === 'Enter' && e.target.tagName === 'SELECT') go(e);
          }}>
      <label className="small terminal-pick-branch">
        <span>Open a terminal in the folder of</span>
        <select value={on} onChange={(e) => setOn(e.target.value)} disabled={opening}>
          {choices.map((c) => <option key={c.name} value={c.name}>{c.label}</option>)}
        </select>
      </label>
      {!choices.length && <span className="muted small">There is no branch to open it on yet.</span>}
      <span className="msg-task-buttons terminal-pick-buttons">
        <button type="submit" className="msg-build primary terminal-pick-open" disabled={opening || !on}>{opening ? 'Opening…' : 'Open'}</button>
        <button type="button" className="msg-build" onClick={onCancel}>Cancel</button>
      </span>
    </form>
  );
}

/**
 * A terminal's tab (see Chats.openTerminal in server/chat.js): the person's own shell, in the folder of its branch with the
 * environment a job there gets, shown on its live screen unless the person picks the plain log. Its top bar has "Make a job from
 * a command here" (see TerminalCommands), "Close terminal" (which ends the shell, asking first while something still runs
 * in it), the Plain log | Live screen switch and Expand; never "Run again" or the other runs, as a terminal has only the one.
 * `onMakeJob(command, branch)` opens the New job form filled in; the terminal stays open.
 */
function TerminalTab({ tab, run, half = false, branches, onPage, onMakeJob }) {
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [ask, setAsk] = useState(null); // what to ask before closing, while something still runs in it
  const [picking, setPicking] = useState(false);
  const [view] = useJobView(run.id, usualView(run));
  const running = run.status === 'running';
  const enc = encodeURIComponent(tab.id);
  const close = async (sure = false) => {
    setBusy('close');
    setError(null);
    try {
      const res = running ? await api(`/api/console/tabs/${enc}/close-terminal`, { sure }) : await api(`/api/console/tabs/${enc}/close`, {});
      setAsk(res?.ask ?? null);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className={`console-tab console-terminal${expanded ? ' expanded' : ''}`} aria-label={tabTitle(tab, [run])}>
      {half && <HalfTitle title={tabTitle(tab, [run])} />}
      <div className="console-run-top">
        <span className="msg-run-label">Terminal</span>
        <span className={`msg-run-state small${running ? ' live' : ''}`}>{running ? `open on ${run.branch}` : jobCard(run, run).state}</span>
        <span className="msg-task-buttons console-buttons">
          <button type="button" className={`msg-build${picking ? ' active' : ''}`} onClick={() => setPicking((p) => !p)} aria-expanded={picking}
                  aria-label="Pick one of the commands typed in this terminal and make a job of it"
                  title="Pick one of the commands typed in this terminal: it opens the New job form filled in with it, to name it, put it in the queue or start it. The terminal stays open.">
            <span className="console-label-long">Pick a command to make a job from</span>
            <span className="console-label-short">Pick a command…</span>
          </button>
          <button type="button" className="msg-build" disabled={!!busy} onClick={() => close(false)}
                  title={running ? 'End this terminal and close its tab (it asks first if something still runs in it). It is kept under Closed.' : 'Close this tab. It is kept under Closed, from where you can open it again; removing it there deletes it for good.'}>
            {busy === 'close' ? 'Closing…' : running ? 'Close terminal' : 'Close tab'}
          </button>
          <span className="console-view-buttons">
            <ViewSwitch job={run} />
            <button className="link small console-expand" onClick={() => setExpanded((x) => !x)} aria-pressed={expanded}
                    title={expanded ? 'Show the terminal at its usual size again, with the details' : 'Let the terminal fill the Console (or this half of it)'}>
              {expanded ? 'Shrink' : 'Expand'}
            </button>
          </span>
        </span>
      </div>
      {ask && (
        <div className="terminal-confirm small" role="alertdialog" aria-label="Close this terminal?">
          <span>{ask}</span>
          <span className="msg-task-buttons">
            <button type="button" className="msg-build danger" disabled={!!busy} onClick={() => close(true)}>{busy === 'close' ? 'Closing…' : 'Close it anyway'}</button>
            <button type="button" className="msg-build" disabled={!!busy} onClick={() => setAsk(null)}>Keep it open</button>
          </span>
        </div>
      )}
      {picking && (
        <TerminalCommands tabId={tab.id} onClose={() => setPicking(false)}
                          onPick={(command, on) => {
                            setPicking(false);
                            onMakeJob?.(command, on);
                          }} />
      )}
      {error && <span className="error small">{error}</span>}
      {!expanded && (
        <div className="console-run-head">
          <span className="console-version small" title={versionTitle(run, branches)}>
            Your own shell ({run.terminal}), in the folder of <b>{versionWords(run, branches, { quiet: true }) || run.branch}</b>
            {branchRemoved(run, branches) && <> <span className="console-branch-gone" title={BRANCH_REMOVED_TITLE}>({BRANCH_REMOVED})</span></>}
            <RanIn run={run} />
          </span>
        </div>
      )}
      <div className={`job-card console-job${running ? ' live' : ''}${view === 'terminal' && canTerminal(run) ? ' terminal' : ''}`}>
        <JobView job={run} jobId={run.id} running={running} fill={expanded}>
          <JobOutput key={run.id} jobId={run.id} running={running} fill={expanded} half={half} />
        </JobView>
        {running && <JobInput job={run} quiet={view === 'terminal'} />}
        {!expanded && !running && hasMadeFiles(run) && <MadeFiles jobId={run.id} pictures={run.pictures} others={run.otherFiles} more={run.otherFilesMore} stopped={run.madeFilesStopped} outside={run.outsidePictures} outsideMore={run.outsideMore} madeIn={run.madeIn} onPage={onPage} />}
      </div>
      {/* (The variables it got from the project: folded under the terminal, as for a job.) */}
      {!expanded && <RunDetails run={run} />}
    </section>
  );
}

/**
 * "Make a job from a command here": the commands typed in terminal tab `tabId`, newest first (from its own history, see
 * ChatJobs.history in server/chatJobs.js). Picking one calls `onPick(command, branch)` with the terminal's branch.
 */
function TerminalCommands({ tabId, onPick, onClose }) {
  const [found, setFound] = useState(null); // { branch, commands }
  const [error, setError] = useState(null);
  const box = useRef(null);
  // (In sight once filled in: on a phone it may open below the screen's edge.)
  useEffect(() => {
    if (found || error) box.current?.scrollIntoView?.({ block: 'nearest' });
  }, [found, error]);
  useEffect(() => {
    let gone = false;
    api(`/api/console/tabs/${encodeURIComponent(tabId)}/history`)
      .then((res) => !gone && setFound(res))
      .catch((err) => !gone && setError(err.message));
    return () => {
      gone = true;
    };
  }, [tabId]);
  return (
    <div ref={box} className="terminal-commands" role="group" aria-label="Commands typed in this terminal">
      <div className="terminal-commands-head small">
        <span>
          Pick a command you typed here (newest first). It opens the New job form filled in with it
          {found?.branch ? <>, on <b>{found.branch}</b></> : ''}, where you can name it, put it in the queue or start it.
        </span>
        <button type="button" className="link small" onClick={onClose}>Cancel</button>
      </div>
      {error && <span className="error small">{error}</span>}
      {!found && !error && <span className="muted small">Looking…</span>}
      {found && !found.commands.length && (
        <p className="muted small">
          No commands typed here yet. Type one in the terminal and press Enter: it shows up here once the terminal is ready
          for the next one.
        </p>
      )}
      {found?.commands?.length > 0 && (
        <ul className="terminal-command-list">
          {found.commands.map((c) => (
            <li key={c}>
              <button type="button" className="terminal-command" onClick={() => onPick(c, found.branch)} title={`Make a job of: ${c}`}>
                <code>{c}</code>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Who started a run (see runWho): for one that came from a chat still there, a link that opens that chat at the message
 * with its command; otherwise plain words (the person ran it here, or its chat was removed).
 */
/**
 * For a run's tab in the row of runs: the variables set for it only, so runs that differ only in their environment can
 * be told apart ("\nEnvironment: CUDA_VISIBLE_DEVICES= (empty)"); '' when it had none.
 */
function runEnvTitle(j) {
  const words = j.status === 'queued' ? ownEnvWords({ vars: (j.jobVars ?? []).map((v) => ({ ...v, from: 'job' })) }) : ownEnvWords(j.ranWith);
  return words ? `\nEnvironment: ${words}` : '';
}

function RunWho({ run, chats, archive, onShowChat }) {
  const words = runWho(run, chats, archive);
  const at = chats ? runChat(run, chats, archive) : null;
  if (!at || at.where === 'gone' || !onShowChat) return words;
  return (
    <button type="button" className="link console-run-chat" onClick={() => onShowChat(at)} title={runChatTitle(at)}>{words}</button>
  );
}

/** The title at the top of a half of a split Console: which tab, and which of its runs, it shows (see halfTitle). */
function HalfTitle({ title }) {
  return <h3 className="console-half-title" title={title}>{title}</h3>;
}

/** What the draft says before a branch is picked when the project has several slots (no Run button: the slot rows start it). */
const PICK_THEN_SLOT = 'Pick a branch, then the slot to run it in.';

/**
 * The line that takes the place of the "Run N (new)" tab after Cancel: says the setup was dropped and nothing started, with
 * "Undo" to bring it back as it was left (see dropDraft). It goes by itself after a few seconds (`onGone`).
 */
function DroppedDraft({ count, onUndo, onGone }) {
  useEffect(() => {
    const t = setTimeout(onGone, DROPPED_FOR);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="console-dropped small muted" role="status">
      <span>{droppedWords(count)}</span>
      <button type="button" className="link small" onClick={onUndo} title="Bring the setup back as you left it, with what you typed or picked">Undo</button>
    </div>
  );
}

/**
 * The next run of a job, set up in its draft "Run N+1 (new)" tab (see TabView and runDraft.js), in a card: its command
 * (from the latest run, `latest`), the branch it will run on, what it will run in (see RanIn) and the variables set for
 * this job only, then the branch picker ("Run again on another branch…", `draft.way` 'other'), the slot rows ('slots', or
 * 'other' with a branch picked when the project asks for a slot first: `pickSlot`), or for "Edit and run again…" ('edit')
 * all of these to change, in CommandForm. `onStart(body)` starts it; Cancel (`onCancel`) drops the draft. `shown`: it is
 * on show; while an older run is, it is only hidden, so what was typed or picked stays. `gone`: the job's branch was
 * removed, so only another branch can be picked. `depChoice`: the branches of other projects it uses (the latest run's,
 * see Chats.rerun, unless the person picked others), shown and changeable there (`onDepChoice`).
 */
export function RunDraft({ draft, shown, latest, gone, branches, defaultBranch, pickSlot, jobs, slots, tabs, resources, backTo, busy, startingIn, onStartIn, label, onBranch, onStart, onCancel, depChoice = null, onDepChoice = null }) {
  const way = draft.way;
  const on = draft.branch;
  const slotRows = pickSlot && !!on;
  const box = useRef(null);
  // (The branch picker is ready to use at once; "Edit and run again" focuses its command itself, see CommandForm. The tab's
  // top bar and row of runs stay in sight above it, so the draft tab is seen to be the one on show.)
  useEffect(() => {
    box.current?.querySelector('.console-rerun-on')?.focus({ preventScroll: true });
    box.current?.closest('.console-tab')?.querySelector('.console-run-top')?.scrollIntoView?.({ block: 'nearest' });
  }, []);
  return (
    <section ref={box} className="console-draft" hidden={!shown} aria-label={`${label}: set up`}
             onKeyDown={(e) => {
               if (e.key === 'Escape' && way !== 'edit') {
                 e.preventDefault();
                 e.stopPropagation();
                 onCancel();
               }
             }}>
      <h3>{way === 'edit' ? 'Edit and run again' : way === 'other' ? 'Run again on another branch' : 'Run again'}</h3>
      {way === 'edit' ? (
        <CommandForm
          command={latest.command}
          vars={latest.jobVars}
          deps={depChoice}
          varsOf={latest.id}
          branch={gone ? defaultBranch : latest.branch}
          branches={branches}
          defaultBranch={defaultBranch}
          submit="Run"
          hint="It runs on the latest commit of the branch you pick, as the next run of this job."
          onCancel={onCancel}
          queueable
          slotRows
          ranIn
          jobs={jobs}
          slots={slots}
          slot={backTo}
          tabs={tabs}
          resources={resources}
          onRun={onStart}
        />
      ) : (
        <>
          <code className="msg-run-command">{latest.command}</code>
          <span className="console-version small">
            {way === 'other'
              ? <>Will run on <RerunOn own={latest.branch} branches={branches} defaultBranch={defaultBranch} disabled={!!busy} value={on ?? ''} onPick={onBranch} pickSlot={pickSlot} /></>
              : <>Will run on <b>{on}</b>, on its latest commit</>}
            <RanIn run={latest} queued />
          </span>
          <WillEnvLine own={rowsFrom(latest.jobVars)} />
          {on && <ChooseRunDeps branch={on} choice={depChoice} onChoice={onDepChoice} disabled={!!busy} />}
          {/* (With several slots there is no Run button: the slot rows that start it come once a branch is picked.) */}
          {pickSlot && way === 'other' && !on && <p className="console-draft-hint muted small">{PICK_THEN_SLOT}</p>}
          {slotRows && (
            <SlotChoice again jobs={jobs} slots={slots} tabs={tabs} suggested={backTo} resources={resources} disabled={!!busy} busySlot={busy === 'rerun' ? startingIn : null}
                        onPick={(slot) => {
                          onStartIn(slot);
                          onStart({ branch: on, queue: true, slot });
                        }} />
          )}
          {slotRows && <QueuePausedNotice />}
          <div className="msg-task-buttons console-draft-buttons">
            {!pickSlot && way === 'other' && (
              <button type="button" className="msg-build primary" disabled={!!busy || !draftRunnable(draft, pickSlot)} onClick={() => onStart({ branch: on })}
                      title={on ? `Run ${latest.command} on the latest commit of ${on}` : 'Pick the branch to run it on first'}>
                {busy === 'rerun' ? 'Starting…' : 'Run'}
              </button>
            )}
            <button type="button" className="msg-build" onClick={onCancel} disabled={!!busy}
                    title="Drop this run's setup and go back to the run on show before">Cancel</button>
          </div>
        </>
      )}
    </section>
  );
}

/**
 * "Run it again on [branch]", in a job's draft tab once "Run again on another branch…" is picked from the Run again
 * menu: the branch picked (`value`, '' for none yet), another than the job's own (`own`), typically where Claude built
 * a fix; `onPick(branch)` when one is picked. It says so when there is no other branch. `pickSlot`: the project asks for a
 * slot too, so its hover text says that comes next.
 */
function RerunOn({ own, branches, defaultBranch, disabled, value = '', onPick, pickSlot = false }) {
  const choices = rerunChoices(own, branches, defaultBranch).filter((c) => c.name !== own);
  if (!choices.length) return <span className="muted">another branch: there is none yet.</span>;
  return (
    <select className="console-rerun-on" value={value} disabled={disabled} aria-label="Run again on another branch"
            title={`Run it again on the latest commit of another branch, for example the one where Claude built a fix${pickSlot ? `. ${PICK_THEN_SLOT}` : ''}`}
            onChange={(e) => e.target.value && onPick(e.target.value)}>
      <option value="">Pick a branch…</option>
      {choices.map((c) => <option key={c.name} value={c.name}>{c.label}</option>)}
    </select>
  );
}

/**
 * A command and the branch to run it on, for "+ New job" and "Edit and run again": `onRun({ command, branch })` runs it
 * (resolving with something when it started, null when it didn't, its error shown by the caller; "Run" sends `queue:
 * false`). With `queueable`, an "Add to queue" button puts it in the project's queue instead (`onRun({ command, branch,
 * queue: true, slot })`), in the slot picked beside it when the project has several (`slots`; `slot`: where to start,
 * else the default; `jobs`: every job, to say how each slot stands; `resources`: the computer's free memory and CPU).
 * `ranIn`: say what it will run in (see RanIn) beside the branch. `deps`: the branches of other projects it starts
 * with (for "Edit and run again", the latest run's); once given, it always sends its whole choice (`{}` for none).
 */
function CommandForm({ command = '', vars = null, varsOf = null, deps = null, branch, branches, defaultBranch, ownWord = 'its own', submit, hint, onRun, onCancel, queueable = false, slotRows = false, ranIn = false, jobs = [], slots = 1, slot = null, resources = null, tabs = [], named = false }) {
  const paused = useQueuePaused();
  const [text, setText] = useState(command);
  // (With `named`: a name for the new job's tab, if the person gives one; else it is called by its command.)
  const [name, setName] = useState('');
  // Environment variables for this job only (see RunVars.jsx), starting from those of the run it repeats (`vars`, of
  // job `varsOf`, whose secret values are fetched only when "Show" is pressed).
  const [ownVars, setOwnVars] = useState(() => rowsFrom(vars));
  const [varsError, setVarsError] = useState(null);
  const reveal = varsOf ? async (row) => (await api('/api/console/vars/reveal', { job: varsOf, name: row.was ?? row.name })).value : null;
  // The slot "Add to queue" puts it in (with several, see Slots.jsx): `slot` (where it ran before), else the default.
  const [into, setInto] = useState(() => startSlot(jobs, slots, slot));
  // (The picker is shown with several slots, or when a new slot can be added; "new" is "+ New slot", a temporary one.)
  const newOffer = newSlotOffer(jobs, slots);
  const picking = slots > 1 || slotLines(jobs, slots).length > 1 || !!newOffer;
  const toNew = into === 'new' && !!newOffer;
  // (`slotRows`, "Edit and run again": with several slots the slot rows start it in the slot tapped, in place of the picker and
  // "Add to slot"; with a single slot nothing changes.)
  const rows = slotRows && picking;
  // (The queue button's words, which the hint under the form names too.)
  const queueLabel = toNew ? `Add to new slot ${newOffer}` : slotLines(jobs, slots).length > 1 ? `Add to slot ${into === 'new' ? startSlot(jobs, slots) : into}` : 'Add to queue';
  const [on, setOn] = useState(branch ?? defaultBranch ?? branches[0]?.name ?? '');
  // Which branch of each other project installed in the environment it runs against, for this run only (see RunDeps.jsx);
  // for "Edit and run again", starting from those the latest run used (`deps`, see Chats.rerun).
  const [depChoice, setDepChoice] = useState(deps);
  const [sending, setSending] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    const el = box.current;
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }, []);
  const go = async (e, { queue = false, slot: pick = null } = {}) => {
    e?.preventDefault();
    if (!text.trim() || !on || sending) return;
    const own = rowsBody(ownVars);
    setVarsError(own.error ?? null);
    if (own.error) return;
    setSending(queue ? 'queue' : 'run');
    try {
      await onRun({ command: text, branch: on, queue: !!queue, ...(named && name.trim() ? { name: name.trim() } : {}), ...(queue && pick ? { slot: pick } : queue && picking ? { slot: toNew ? 'new' : into === 'new' ? startSlot(jobs, slots) : into } : {}), ...(depChoice ? { deps: depChoice } : deps ? { deps: {} } : {}), vars: own.vars });
    } finally {
      setSending(false);
    }
  };
  return (
    <form className="console-form" onSubmit={go}>
      <textarea
        ref={box}
        className="msg-run-command-edit"
        value={text}
        rows={Math.min(6, Math.max(2, text.split('\n').length))}
        placeholder="The command to run, for example: npm test"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        aria-label="The command to run"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) go(e);
          else if (e.key === 'Escape' && onCancel) {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          }
        }}
      />
      {named && (
        <label className="small console-form-name">
          Name{' '}
          <input type="text" value={name} maxLength={40} placeholder="optional, for example: Training run" onChange={(e) => setName(e.target.value)}
                 aria-label="A name for this job (optional)" />
        </label>
      )}
      <label className="small console-form-branch">
        On branch{' '}
        <select value={on} onChange={(e) => setOn(e.target.value)}>
          {rerunChoices(branch, branches, defaultBranch, { ownWord }).map((c) => <option key={c.name} value={c.name}>{c.label}</option>)}
        </select>
        {/* (`ranIn`, "Edit and run again": what it will run in, as for a run waiting in the queue.) */}
        {ranIn && <RanIn run={null} queued />}
      </label>
      <ChooseRunDeps branch={on} choice={depChoice} onChoice={setDepChoice} disabled={!!sending} />
      <JobVars rows={ownVars} onChange={setOwnVars} disabled={!!sending} reveal={reveal} />
      {varsError && <span className="error small">{varsError}</span>}
      {queueable && !rows && <SlotPicker jobs={jobs} slots={slots} tabs={tabs} value={into} onChange={setInto} resources={resources} disabled={!!sending} />}
      {queueable && rows && (
        <SlotChoice again jobs={jobs} slots={slots} tabs={tabs} suggested={slot} resources={resources} disabled={!!sending || !text.trim() || !on}
                    busySlot={sending === 'queue' ? into : null} onPick={(s) => { setInto(s); go(null, { queue: true, slot: s }); }} />
      )}
      {queueable && <QueuePausedNotice />}
      <span className="muted small">{hint}{queueable && ` ${queueHint(queueLabel, { rows })}`}</span>
      <div className="msg-task-buttons keep-in-reach">
        <button type="submit" className="msg-build primary" disabled={!!sending || !text.trim() || !on}
                title={queueable ? startNowTitle(paused) : 'Run it now, this one time, on the branch above'}>{sending === 'run' ? 'Starting…' : submit}</button>
        {queueable && !rows && (
          <button type="button" className="msg-build" disabled={!!sending || !text.trim() || !on} onClick={(e) => go(e, { queue: true })}
                  title="Put it in the project's queue: it starts by itself once the queued jobs before it have ended, one at a time">
            {sending === 'queue' ? 'Adding…' : queueLabel}
          </button>
        )}
        {onCancel && <button type="button" className="msg-build" onClick={onCancel} disabled={!!sending}>Cancel</button>}
      </div>
    </form>
  );
}

/**
 * "+ New job": a command of the person's own, on the branch they pick (the chat's by default), in a tab of its own.
 * `command`: what it starts with (a command typed in a terminal, see TerminalCommands), with that terminal's branch.
 */
function NewJob({ branches, defaultBranch, branch, command = '', onStarted, onCancel, jobs = [], slots = 1, resources = null, tabs = [] }) {
  const [error, setError] = useState(null);
  return (
    <section className="console-tab console-new" aria-label="New job">
      <h3 className="small">New job{command ? ' from a command typed in a terminal' : ''}</h3>
      <CommandForm
        command={command}
        named
        branch={branch}
        branches={branches}
        defaultBranch={defaultBranch}
        ownWord={command ? "the terminal's" : "this chat's"}
        submit="Run"
        hint="It runs in the branch's folder (the project's own folder for the main line), on its latest commit, as a job of its own. Claude can see it, and you can run it again later."
        onCancel={onCancel}
        queueable
        jobs={jobs}
        slots={slots}
        tabs={tabs}
        resources={resources}
        onRun={async (body) => {
          setError(null);
          try {
            const res = await api('/api/console/jobs', body);
            onStarted?.(res.tab);
            return res;
          } catch (err) {
            setError(err.message);
            return null;
          }
        }}
      />
      {error && <span className="error small">{error}</span>}
    </section>
  );
}

/**
 * The closed tabs, latest closed first, each with its command, how many runs and the last one's commit, "Open again" and
 * "Remove" (for good, with its output: `onRemove(tab)` opens the window that asks, where files its runs made can go too,
 * see RemoveTab.jsx); "Remove all" at the top opens a window listing the tabs and removes them all once confirmed, never any files. The list
 * itself updates as the server tells the page a tab is gone.
 */
function ClosedList({ tabs, jobs, made = [], branches, toast, onOpened, onRemove }) {
  const [askingAll, setAskingAll] = useState(false);
  // (Tabs with files Claude made are only removed one by one, each asking about its files.)
  const plain = tabs.filter((t) => !t.made);
  const reopen = async (t) => {
    try {
      const res = await api(`/api/console/tabs/${encodeURIComponent(t.id)}/reopen`, {});
      onOpened?.(res.tab);
    } catch (err) {
      toast?.(err.message, 'error');
    }
  };
  return (
    <section className="console-tab console-closed" aria-label="Closed jobs">
      <div className="console-closed-head">
        <h3 className="small">Closed jobs</h3>
        {plain.length > 0 && (
          <button type="button" className="link small console-closed-remove-all" onClick={() => setAskingAll(true)}
                  title="Remove every closed job and its output for good (the files they made stay)">Remove all</button>
        )}
      </div>
      <p className="muted small">Their output is kept (and Claude can still read it). Open one again to see it or run it again, or remove it for good.</p>
      <ul className="console-closed-list">
        {tabs.map((t) => {
          const runs = tabRuns(t, jobs);
          const last = runs.at(-1);
          const d = t.made ? made.find((x) => x.id === t.made) : null;
          const about = t.made ? (d ? `files Claude made · ${runWords(lastRun(d)).state}` : 'files Claude made')
            : last ? `last on ${versionWords(last, branches, { quiet: true })}${branchRemoved(last, branches) ? ` (${BRANCH_REMOVED})` : ''} · ${jobCard(last, last).state}` : '';
          return (
            <li key={t.id} className="console-closed-item">
              <div className="console-closed-info">
                <b>{tabTitle(t, jobs)}</b>
                <span className="muted small">
                  {runs.length} {runs.length === 1 ? 'run' : 'runs'}{about && ` · ${about}`}
                </span>
              </div>
              <span className="console-closed-buttons">
                <button type="button" className="console-closed-open" onClick={() => reopen(t)} title="Open this tab again">Open again</button>
                <button type="button" className="console-closed-remove" onClick={() => onRemove(t)}
                        title="Remove this tab and its output for good (it asks first, also whether to delete the files it made)">Remove</button>
              </span>
            </li>
          );
        })}
      </ul>
      {askingAll && createPortal(
        <RemoveAllTabsDialog items={plain.map((t) => ({ id: t.id, title: tabTitle(t, jobs), runs: tabRuns(t, jobs).length }))} left={tabs.length - plain.length} onClose={() => setAskingAll(false)} />,
        document.body,
      )}
    </section>
  );
}

/**
 * A web page in the Console window (`page`: { url, title }): one a job made, shown over the Console's view, with a way to open it in a tab of its own
 * and back to the Console. An address of this computer
 * (localhost) is shown at the address the app itself was reached at, so it also works from another device.
 */
export function BrowserPane({ page, onClose }) {
  const [round, setRound] = useState(0);
  const url = reachable(page.url);
  let same = true;
  try {
    same = new URL(url, window.location.href).origin === window.location.origin;
  } catch {
    /* kept sandboxed */
  }
  return (
    <div className="browser-pane" role="region" aria-label="Web page">
      <div className="browser-bar small">
        <span className="browser-address" title={url}>{page.title ?? url}</span>
        <span className="term-buttons">
          <button type="button" className="link small" onClick={() => setRound((n) => n + 1)} title="Load the page again">Reload</button>
          <a href={url} target="_blank" rel="noreferrer">Open in a new tab</a>
          <button type="button" className="link small" onClick={onClose}>Back to the Console</button>
        </span>
      </div>
      {/* (The app's own pages run sandboxed, so they can't reach Branch Space; another program's server keeps its own.) */}
      <iframe key={`${url}:${round}`} src={url} title={page.title ?? url}
              sandbox={same ? 'allow-scripts allow-forms' : 'allow-scripts allow-forms allow-same-origin allow-popups'} />
    </div>
  );
}

/** `url` with "localhost" swapped for the host the app was reached at, when the page isn't on this computer. */
function reachable(url) {
  try {
    const u = new URL(url, window.location.href);
    const here = window.location.hostname;
    const local = (h) => h === 'localhost' || h === '127.0.0.1' || h === '0.0.0.0' || h === '[::1]';
    if (local(u.hostname) && !local(here)) u.hostname = here;
    else if (u.hostname === '0.0.0.0') u.hostname = 'localhost';
    return u.href;
  } catch {
    return url;
  }
}

