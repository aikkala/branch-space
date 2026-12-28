import { useState } from 'react';
import { useModelOptions } from './ModelPick.jsx';
import { useModelOutcomes } from './ModelOutcomes.jsx';
import { taskModelTag } from './taskModel.js';
import { Window } from './Window.jsx';
import { autopilotScope, autopilotSwitches, switchTitle, overlapWaits, overlapWords, pickedLine } from './autopilotScope.js';
import { pickLooks, togglePicked } from './autopilotPick.js';
import { canEditTask, canMoveTask, canPlanOneTask, continuingText, resetText } from './taskActions.js';
import { noteBranch } from './autopilotNote.js';
import { taskIssues } from './taskIssues.js';
import { FixesIssues } from './FixesIssues.jsx';
import { taskDepWords } from './runDeps.js';
import { fellBackWords } from './taskStart.js';
import { StopAsk } from './StopAsk.jsx';
import { otherWork, workingWords } from './tasksInProgress.js';
import { stopAutopilotAsk, stopAutopilotRequest, tasksBuilding } from './stopAsk.js';
import { openSignIn } from './signInNotice.js';

// Hover text on "continues X": a task built right on that branch, not on a new one.
const CONTINUES_TITLE = 'Built right on this branch, committing there: no new branch, and the branch is never removed with the task';
// (No word for a waiting task: its group, "Up next", says it, and what it waits for, if anything, is on its row.)
const STATUS_TEXT = { building: 'Claude working', done: 'Done', failed: "Didn't finish", skipped: 'Skipped by Claude', question: 'Claude has a question', suggested: 'Suggested by Claude', draft: 'Draft' };
// Hover text on "Only the tasks I pick": what else autopilot builds.
const PICK_ALONG_TITLE = 'Click tasks in the list to pick them, and again to leave them out. If a picked task builds on another task, that one comes along and is built first.';
// Hover text on "Put the finished work together on one new branch": both ways.
const GATHER_TITLE = 'Ticked: autopilot makes one new branch and adds each finished task to it, so you review and merge them together, instead of many separate branches that may clash with each other. Unticked: each task stays on a branch of its own, to look at and merge one by one.';

/** What autopilot does at Claude's usage limit, as the Settings switch has it. */
function limitWords(autopilot) {
  return autopilot?.resumeAfterLimit === false
    ? 'When Claude reaches its usage limit, autopilot stops (you can change this in Settings).'
    : 'When Claude reaches its usage limit, autopilot pauses until the limit resets, then carries on (you can change this in Settings).';
}

/**
 * The task list, docked in the bottom-left corner: small (just a button) until opened.
 * `tasks` is the server's view: { tasks, plan, autopilot }.
 */
export function TasksPanel({ tasks: view, open, onOpen, onMinimize, chatOpen, onNew, onClickTask, onPlan, onAutopilot, onResume, onHideNote, onAutopilotTask, onMove, onClearFinished, onDismissPlan, onMerge, onAcceptSuggestion, onDeclineSuggestion, onRetryTask, onRemoveTask, branches = [], defaultBranch, onShowBranch, knownIssues = [], jobs = {} }) {
  const [showFinished, setShowFinished] = useState(false);
  const modelOptions = useModelOptions();
  const outcomes = useModelOutcomes(); // how each model pick held up here: in the model tag's hover text
  // Choosing which tasks autopilot builds, before switching it on: all of them, or only the picked ones.
  const [choosing, setChoosing] = useState(false);
  const [pickMode, setPickMode] = useState('all');
  const [picked, setPicked] = useState([]);
  // "Stop autopilot" while it builds tasks asks first: stop them too, or only autopilot (see stopAsk.js).
  const [stopping, setStopping] = useState(false);
  const all = view?.tasks ?? [];
  const plan = view?.plan ?? {};
  const autopilot = view?.autopilot ?? {};
  const waiting = all.filter((t) => t.status === 'waiting');
  const planOne = canPlanOneTask(waiting, modelOptions);
  // Saved unfinished by the person: left out of planning and autopilot unless added to the list or picked by hand.
  const drafts = all.filter((t) => t.status === 'draft');
  // Tasks picked earlier may have started meanwhile: only waiting ones can still be picked.
  const pickedNow = picked.filter((id) => waiting.some((t) => t.id === id) || drafts.some((t) => t.id === id));
  const canStart = pickMode === 'pick' ? pickedNow.length > 0 : waiting.length > 0;
  // Picking in the task list itself: clicking a waiting task picks or un-picks it instead of opening it.
  const picking = !autopilot.on && choosing && pickMode === 'pick';
  const looks = picking ? pickLooks(all, picked) : null;
  const startAutopilot = () => {
    onAutopilot(pickMode === 'pick' ? { on: true, only: pickedNow } : { on: true });
    setChoosing(false);
  };
  // While autopilot builds only picked tasks: those and the tasks they build on (as on the server).
  const scope = autopilot.on && Array.isArray(autopilot.only) ? autopilotScope(all, autopilot.only) : null;
  // While autopilot runs: the "Autopilot: on / off" switch on each waiting task (see autopilotSwitches).
  const switches = autopilot.on ? autopilotSwitches(all, autopilot.only) : null;
  // Waiting tasks held back because they change the same files as a task Claude is busy with (as on the server).
  const overlaps = overlapWaits(all, autopilot);
  // Work Claude is picking up again ("Continue this task") is in progress like the rest; its row says it is continued.
  // If that run ends unfinished it is back under "Didn't finish".
  const building = all.filter((t) => t.status === 'building');
  const continuing = building.filter((t) => t.continuing);
  // Claude's other work going on now (a branch started without a task, a follow-up, a merge it resolves), listed too.
  const others = otherWork(all, jobs);
  const failed = all.filter((t) => t.status === 'failed');
  const finished = all.filter((t) => t.status === 'done');
  // Claude looked and didn't build these (too vague, can't be done, or already there); each says why.
  const skipped = all.filter((t) => t.status === 'skipped');
  // Claude stopped these part-way to ask something; they carry on once answered.
  const asking = all.filter((t) => t.status === 'question');
  // Claude noticed these while working on other tasks; nobody builds them (not autopilot either) until the person accepts.
  const suggested = all.filter((t) => t.status === 'suggested');
  const thinking = plan.status === 'thinking';
  const byId = new Map(all.map((t) => [t.id, t]));
  const side = chatOpen ? ' beside-chat' : '';
  const gather = autopilot.gather !== false;
  const gatherFrom = autopilot.gatherFrom || defaultBranch;
  // Branches a gathering branch can be made from (not autopilot's own gathering branches).
  const gatherChoices = [...new Set([gatherFrom, ...branches.filter((b) => !b.startsWith('autopilot/'))].filter(Boolean))];
  const paused = autopilot.on && autopilot.pausedUntil ? new Date(autopilot.pausedUntil) : null;
  // Claude's suggestions (from planning) to do several tasks as one; nothing is combined until the person agrees.
  const merges = (plan.merges ?? []).filter((m) => m.ids.every((id) => byId.get(id)?.status === 'waiting'));
  // The branch autopilot's note names ("… together on autopilot/…"), shown as a link while that branch is there.
  const noteLink = noteBranch(autopilot.note, branches);
  // Started by itself (Settings → Use leftover Claude allowance): says why, with Stop right there.
  const leftover = autopilot.on ? autopilot.leftover : null;
  const buildingNow = tasksBuilding(all);
  const stopAsk = stopAutopilotAsk(buildingNow);
  // Stops at once when autopilot builds nothing; otherwise asks (the answer ends the jobs of the tasks it builds, or not).
  const stopAutopilot = () => (stopAsk.ask ? setStopping(true) : onAutopilot(stopAutopilotRequest('only')));
  const stopAsking = stopping && stopAsk.ask && (
    <StopAsk ask={stopAsk} onCancel={() => setStopping(false)}
             onChoose={async (choice) => { await onAutopilot(stopAutopilotRequest(choice)); setStopping(false); }} />
  );

  if (!open) {
    const bits = [];
    if (asking.length) bits.push(`${asking.length} ${asking.length === 1 ? 'question' : 'questions'} for you`);
    if (drafts.length) bits.push(`${drafts.length} ${drafts.length === 1 ? 'draft' : 'drafts'}`);
    if (suggested.length) bits.push(`${suggested.length} suggested by Claude`);
    if (merges.length) bits.push(`${merges.length === 1 ? 'a suggestion' : `${merges.length} suggestions`} to combine tasks`);
    if (building.length + others.length) bits.push(`${building.length + others.length} in progress${continuing.length ? ` (${continuing.length} being continued)` : ''}`);
    if (waiting.length) bits.push(`${waiting.length} to build`);
    return (
      <>
      <div className={`tasks-dock${side}`}>
        <button className={`tasks-pill${autopilot.on ? ' autopilot' : ''}${asking.length || merges.length ? ' asking' : ''}`} onClick={onOpen} title="Show the task list">
          {building.length + others.length > 0 && <span className="spinner" />}
          <b>Tasks</b>
          {bits.length > 0 ? ` · ${bits.join(', ')}` : ' · none yet'}
          {autopilot.on && <span className="autopilot-tag">{paused || autopilot.signedOut ? 'Autopilot paused' : leftover ? 'Autopilot · using leftover allowance' : 'Autopilot'}</span>}
        </button>
        {leftover && (
          <button className="tasks-stop-autopilot" onClick={stopAutopilot}
                  title={`${leftover.text ?? 'Autopilot started by itself to use Claude allowance that would otherwise go unused.'} Click to stop autopilot (tasks Claude is working on now carry on to the end).`}>
            ■ Stop autopilot
          </button>
        )}
        <button className="tasks-new" onClick={onNew} title="Put a new task on the list">＋ New task</button>
      </div>
      {stopAsking}
      </>
    );
  }

  // Start and Cancel: in the options box, or pinned below the list while picking so a long list can't scroll them away.
  const startActions = (
    <p className={`merge-actions${picking ? ' pick-foot' : ''}`}>
      <button className="primary" onClick={startAutopilot} disabled={!canStart}
              title={canStart ? 'Switch autopilot on' : waiting.length || drafts.length ? 'Pick at least one task' : 'There are no waiting tasks to build'}>
        Start autopilot{pickMode === 'pick' && pickedNow.length ? ` (${pickedNow.length} ${pickedNow.length === 1 ? 'task' : 'tasks'})` : ''}
      </button>
      <button onClick={() => setChoosing(false)}>Cancel</button>
    </p>
  );

  const dismiss = (
    <button className="plan-dismiss" onClick={onDismissPlan} aria-label="Hide this" title="Hide this (the order of the tasks stays)">×</button>
  );

  // The model each task is built with (its own, Claude's suggestion, or Settings), shown in every row.
  // `first`: nothing before it on the line, so no " · " in front.
  const modelTag = (t, first = false) => {
    if (t.status === 'done' && !t.model) return null; // built earlier with whatever Settings had then
    const tag = taskModelTag(t, modelOptions, outcomes);
    return <>{first ? '' : ' · '}<span className={`task-model${tag.own ? ` own-${tag.own}` : ''}`} title={tag.title}>{tag.text}</span></>;
  };

  // The "Auto" switch (on / off by colour) on a waiting task while autopilot runs: flipping it changes at once whether autopilot builds
  // it. A task that a task autopilot builds needs stays on (it would be built first anyway).
  const autopilotSwitch = (t, { on, neededBy }) => (
    <span className="task-autopilot">
      <button className={`task-autopilot-switch${on ? ' on' : ''}`} role="switch" aria-checked={on} aria-label="Autopilot builds this task" disabled={!!neededBy}
              onClick={() => onAutopilotTask(t.id, !on)}
              title={switchTitle({ on, neededBy })}>
        <span className="task-autopilot-knob" aria-hidden="true" />
        Auto
      </button>
    </span>
  );

  const row = (t, i) => {
    const dep = t.dependsOn && byId.get(t.dependsOn);
    const look = looks?.get(t.id);
    const pickTitle = look === 'picked' ? 'Picked: click to leave it out'
      : look === 'off' ? 'Only waiting tasks can be picked'
        : look === 'along' ? 'Built anyway, because a picked task builds on it; click to pick it too'
          : 'Click to pick it for autopilot';
    // The GitHub issues it fixes, as links (outside the row's button: a link can't sit inside one).
    const issues = taskIssues(t, knownIssues);
    // Its state in words (none for a waiting task: "Up next" says it), and where it is built.
    const words = t.status === 'waiting' ? null
      : t.continuing ? continuingText(t, jobs[t.branch])
        : t.status === 'building' ? workingWords(jobs[t.branch])
          : STATUS_TEXT[t.status];
    const continues = <span className="task-continues" title={CONTINUES_TITLE}>continues {t.base}</span>;
    const place = t.status === 'draft' ? (t.onBase ? continues : <>from {t.base}</>)
      : t.status === 'suggested' ? (dep && t.suggestedBy?.followUp ? <>builds on <i>{dep.title}</i></> : t.suggestedBy?.followUp ? <>from {t.base}</>
        : t.suggestedBy?.branch ? <>noticed while working on {t.suggestedBy.branch}</> : null)
        : t.status === 'waiting'
          ? dep ? <>builds on <i>{dep.title}</i></> : t.onBase ? continues : t.resumeFrom ? <>carries on from {t.resumeFrom}</> : <>from {t.base}</>
          : t.status === 'skipped' ? null
            : t.onBase ? continues : t.branch ?? null;
    return (
      <li key={t.id} className={`task ${t.status}${look ? ` pick-${look}` : ''}`}>
        <span className="task-body">
          <button className="task-main" aria-pressed={look ? look === 'picked' : undefined} aria-disabled={look === 'off' || undefined}
                  onClick={() => (look ? look !== 'off' && setPicked((p) => togglePicked(p, t.id)) : onClickTask(t))}
                  title={look ? pickTitle : t.status === 'waiting' ? 'Build it now (or let Claude pick its model first), or remove it' : t.status === 'skipped' ? (t.belongsIn ? `Send it to ${t.belongsIn}, make it clearer and put it back, or remove it` : 'Make it clearer and put it back, or remove it') : t.status === 'question' ? 'Open the branch\'s chat to answer Claude\'s question' : t.status === 'draft' ? 'Finish it and add it to the list, or remove it' : t.status === 'suggested' ? 'Read Claude\'s suggestion, then add it to the list, change it or say no thanks' : t.branch ? 'Show its branch' : undefined}>
            <span className="task-title">
              {i != null && <span className="task-num">{i + 1}</span>}
              {t.title}
              {t.id != null && <span className="task-id" title="This task's number: it never changes and is never reused">#{t.id}</span>}
              {look === 'picked' && <span className="pick-tick" aria-hidden="true">✓</span>}
              {look === 'along' && <span className="pick-along-tag">comes along</span>}
            </span>
            <span className="task-meta">
              {words && (
                <span className={`task-status ${t.status}`}>
                  {t.status === 'building' && <span className="spinner" />}
                  {words}
                </span>
              )}
              {words && place && ' · '}
              {place}
              {modelTag(t, !words && !place)}
              {taskDepWords(t.runDepChoice) && <> · <span className="task-run-deps" title="Which version of another project Claude's commands use for this task only">{taskDepWords(t.runDepChoice)}</span></>}
              {!look && switches?.get(t.id)?.neededBy && <> · needed by task #{switches.get(t.id).neededBy}</>}
              {t.status !== 'waiting' && t.movedFrom && t.startedFrom && (
                <> · <span className="task-continued" title={`The work on ${t.movedFrom} was already in ${t.startedFrom}, so it started from the newer ${t.startedFrom}`}>started from {t.startedFrom}, which already has {t.movedFrom}</span></>
              )}
              {t.continuedFrom && <> · <span className="task-continued">picks up from {t.continuedFrom}</span></>}
              {t.attempt > 1 && t.status !== 'waiting' && !t.continuing && <> · <span className="task-continued">attempt {t.attempt}</span></>}
              {t.gatherInto && t.gathered === 'merged' && <> · <span className="task-gathered">added to {t.gatherInto}</span></>}
              {t.gatherInto && t.gathered === 'catching-up' && <> · <span className="spinner" />Claude is fitting it in with the work on {t.gatherInto}</>}
              {t.gatherInto && t.status === 'done' && !t.gathered && <> · being added to {t.gatherInto}</>}
            </span>
            {t.status === 'waiting' && overlaps.has(t.id) && (
              <span className="task-why task-overlap" title="Autopilot doesn't run two tasks that change the same files side by side, so their branches don't clash. It starts this one once that task is done.">
                {overlapWords(overlaps.get(t.id))}
              </span>
            )}
            {t.status === 'waiting' && t.why && <span className="task-why">{t.why}</span>}
            {t.fellBack && <span className="task-why">{fellBackWords(t)}</span>}
            {t.status === 'waiting' && t.mergeProposal && <span className="task-why">Claude suggests combining this with other tasks (see above)</span>}
            {t.mergedFrom?.length > 1 && <span className="task-why">Combined from: {t.mergedFrom.join(' · ')}</span>}
            {t.sentFrom && t.status === 'waiting' && <span className="task-why">Sent here from {t.sentFrom}</span>}
            {t.status === 'skipped' && t.belongsIn && <span className="task-why task-elsewhere">Meant for {t.belongsIn}? Click to send it there</span>}
            {t.status === 'question' && t.question && <span className="task-note">{t.question}</span>}
            {t.note && <span className="task-note">{t.note}</span>}
          </button>
          <FixesIssues issues={issues} className="task-issues" />
          {/* Claude didn't build it: make it clearer (in its window), try again as it is, or take it off. */}
          {!look && t.status === 'skipped' && (
            <span className="task-row-actions">
              <button onClick={() => onClickTask(t)} title="Open it to make the description clearer, then put it back in the list">Edit</button>
              <button onClick={() => onRetryTask(t.id)} title="Put it back in the list as it is, for Claude to try again when its turn comes">Retry</button>
              <button className="danger" onClick={() => onRemoveTask(t.id)} title="Take it off the list">Remove</button>
            </span>
          )}
        </span>
        {!look && t.status === 'suggested' && (
          <span className="task-suggest-actions">
            <button className="primary" onClick={() => onAcceptSuggestion(t.id)} title="Put it with the waiting tasks, so it can be built (also by autopilot)">Add to list</button>
            <button onClick={() => onDeclineSuggestion(t.id)} title="Take Claude's suggestion off the list">No thanks</button>
          </span>
        )}
        {!look && t.status === 'draft' && (
          <span className="task-suggest-actions">
            <button className="primary" onClick={() => onAcceptSuggestion(t.id)} title="Put it with the waiting tasks, so it can be planned and built (also by autopilot)">Add to list</button>
          </span>
        )}
        {!look && t.status === 'question' && (
          <button className="task-edit" onClick={() => onClickTask(t, { details: true })} aria-label="More" title="More about this task, or remove it">⋯</button>
        )}
        {!look && switches?.has(t.id) && autopilotSwitch(t, switches.get(t.id))}
        {/* Only a task Claude hasn't started on yet can be changed. */}
        {!look && canEditTask(t) && (
          <button className="task-edit" onClick={() => onClickTask(t, { edit: true })} aria-label={`Edit task: ${t.title}`} title="Edit this task: change what it asks for (only possible until Claude starts on it)">✎</button>
        )}
        {t.status === 'waiting' && waiting.length > 1 && (
          <span className="task-move">
            <button onClick={() => onMove(t.id, -1)} disabled={!canMoveTask(waiting, i, -1)} aria-label={`Move task up: ${t.title}`} title="Move this task up the list: Claude does it earlier">↑</button>
            <button onClick={() => onMove(t.id, 1)} disabled={!canMoveTask(waiting, i, 1)} aria-label={`Move task down: ${t.title}`} title="Move this task down the list: Claude does it later">↓</button>
          </span>
        )}
      </li>
    );
  };

  return (
    <>
    <Window as="aside" className={`tasks${side}`} id="tasks" layer="tasks" onMinimise={onMinimize} onClose={onMinimize} flexBody>
      <div className="tasks-head">
        <h2>Tasks</h2>
      </div>

      <div className="tasks-actions">
        <button className="primary" onClick={onNew}>＋ New task</button>
        <button
          onClick={onPlan}
          disabled={thinking || !planOne.enabled}
          title={planOne.why ?? 'Claude sorts the waiting tasks and suggests a model for each: what needs what first, what would clash, what to do first in case Claude reaches its usage limit, and which Claude model and reasoning level suits each task'}
        >
          {thinking ? 'Planning…' : '✦ Plan tasks'}
        </button>
        {autopilot.on ? (
          <>
            <button className="autopilot-toggle on" onClick={stopAutopilot}
                    title={`Stop autopilot${buildingNow.length ? '. You choose whether the task it is building goes on' : '. Tasks Claude is working on now carry on to the end'}`}>
              ■ Stop autopilot
            </button>
          </>
        ) : (
          <button className={`autopilot-toggle${choosing ? ' choosing' : ''}`} onClick={() => setChoosing((c) => !c)} aria-expanded={choosing}
                  title="Claude first plans the tasks: their order, and a model for each (and plans again when you add more), then builds them by itself, from the top of the list down. You choose which tasks first.">
            ▶ Autopilot…
          </button>
        )}
      </div>

      {!autopilot.on && choosing && (
        <div className="autopilot-choose small">
          <p className="autopilot-choose-head"><b>Which tasks should autopilot build?</b></p>
          <label>
            <input type="radio" name="autopilot-which" checked={pickMode === 'all'} onChange={() => setPickMode('all')} />
            {' '}All waiting tasks ({waiting.length}), and any you add later
          </label>
          <label title={PICK_ALONG_TITLE}>
            <input type="radio" name="autopilot-which" checked={pickMode === 'pick'} onChange={() => setPickMode('pick')} disabled={!waiting.length && !drafts.length} />
            {' '}Only the tasks I pick
          </label>
          {pickMode === 'pick' && <p className="muted" title={PICK_ALONG_TITLE}>Pick them in the list below{drafts.length > 0 ? '. Drafts you pick go on the list too' : ''}.</p>}
          <p className="muted autopilot-line">
            <label title={GATHER_TITLE}>
              <input type="checkbox" checked={gather} onChange={(e) => onAutopilot({ gather: e.target.checked })} />
              {' '}Put the finished work together on one new branch
            </label>
            {!gather && <> (unticked: each task stays on a branch of its own, to merge one by one)</>}
            {gather && (
              <>
                {' '}made from{' '}
                <select value={gatherFrom ?? ''} onChange={(e) => onAutopilot({ gatherFrom: e.target.value === defaultBranch ? null : e.target.value })}>
                  {gatherChoices.map((b) => <option key={b} value={b}>{b}</option>)}
                </select>
                {autopilot.gatherBranch && autopilot.gatherBase === gatherFrom && branches.includes(autopilot.gatherBranch) && (
                  <> (carries on with{' '}
                    <button className="link" onClick={() => onShowBranch(autopilot.gatherBranch)} title="Show this branch">{autopilot.gatherBranch}</button>
                    {' '}unless all of its work is in {gatherFrom} already)</>
                )}
              </>
            )}
          </p>
          <p className="muted autopilot-line">{limitWords(autopilot)}</p>
          {!picking && startActions}
        </div>
      )}

      {leftover && (
        <p className="small autopilot-leftover" role="status">
          <b>{leftover.text ?? 'Autopilot started by itself to use Claude allowance that would otherwise go unused.'}</b>{' '}
          You chose this in Settings (“Use leftover Claude allowance”). Claude works on the waiting tasks without anyone
          watching; it never merges into the main line or sends anything to GitHub.{' '}
          <button className="link" onClick={stopAutopilot} title="Stop autopilot (tasks Claude is working on now carry on to the end)">Stop autopilot</button>
        </p>
      )}
      {autopilot.on && (
        <p className="small muted autopilot-line">
          {scope
            ? <>{pickedLine(all, scope)} Claude plans the tasks first, then builds them by itself,{' '}</>
            : <>Claude plans the tasks first (and again when you add tasks), then builds the waiting tasks by itself,{' '}</>}
          <select value={autopilot.maxParallel ?? 1} onChange={(e) => onAutopilot({ maxParallel: Number(e.target.value) })}>
            <option value={1}>one at a time</option>
            <option value={2}>two at a time</option>
            <option value={3}>three at a time</option>
          </select>
          . It stops when the list is done. Switch “Autopilot” off on a waiting task to leave it out. {limitWords(autopilot)}
        </p>
      )}
      {autopilot.on && autopilot.signedOut && (
        <div className="small warning autopilot-paused">
          Paused: Claude is signed out{autopilot.signedOut.name ? ` of ${autopilot.signedOut.name}` : ''}. Autopilot carries on by itself once you{' '}
          <button className="link" onClick={() => openSignIn(autopilot.signedOut)}>sign in again</button>.
        </div>
      )}
      {paused && !autopilot.signedOut && (
        // Short, with the rest folded away, so the tasks below stay in sight (on a phone above all).
        <div className="small warning autopilot-paused">
          Paused until {resetText(paused)}: Claude's usage limit is used up.{' '}
          <button className="link" onClick={onResume} title="Carry on now instead of waiting (if the limit hasn't reset yet, autopilot pauses again)">Carry on now</button>
          <details>
            <summary>More</summary>
            <p>
              Autopilot carries on by itself then, starting with the task it was working on. Switched to another Claude
              account? Click Carry on now. It's safe to try: if the limit is still used up, autopilot just pauses again.
            </p>
          </details>
        </div>
      )}
      {autopilot.on && gather && autopilot.gatherBranch && (
        <p className="small muted autopilot-line">
          Finished tasks are put together on{' '}
          <button className="link" onClick={() => onShowBranch(autopilot.gatherBranch)} title="Show this branch">{autopilot.gatherBranch}</button>
          {' '}(made from {autopilot.gatherBase}), together with tasks from branches that are already part of it. When you
          are happy with it, create one PR from that branch.
        </p>
      )}
      {!autopilot.on && autopilot.note && (
        <p className="small warning plan-note autopilot-note">
          <button className="plan-dismiss" onClick={onHideNote} aria-label="Hide this message" title="Hide this message">×</button>
          {noteLink
            ? <>{noteLink[0]}<button className="link" onClick={() => onShowBranch(noteLink[1])} title="Show this branch">{noteLink[1]}</button>{noteLink[2]}</>
            : autopilot.note}
        </p>
      )}
      {autopilot.on && !paused && !autopilot.signedOut && asking.length > 0 && (
        <p className="small question-note">
          Claude has {asking.length === 1 ? 'a question about a task' : `questions about ${asking.length} tasks`} (below).
          Meanwhile autopilot goes on with the other tasks, and with the asked-about {asking.length === 1 ? 'one' : 'ones'} once you answer.
        </p>
      )}

      {thinking && autopilot.on && <p className="small muted">Autopilot starts building once Claude has planned the order.</p>}
      {thinking && <p className="activity"><span className="spinner" />{plan.activity || 'Claude is planning…'}</p>}
      {plan.status === 'failed' && (
        <p className="error small plan-note">
          {dismiss}
          Couldn't plan the tasks: {plan.error}
          {autopilot.on && ' Autopilot carries on with the list in its current order.'}
        </p>
      )}
      {plan.status === 'done' && plan.summary && (waiting.length > 0 || building.length > 0) && (
        <p className="plan-summary small plan-note">
          {dismiss}
          {/* Autopilot on picked tasks plans only those (and what they build on); the other tasks keep their place. */}
          {plan.picked > 0 && <b title="Autopilot plans only the tasks it was given (and the ones they build on); the other waiting tasks were left as they were">Plan for the {plan.picked} tasks autopilot builds: </b>}
          {plan.summary}
        </p>
      )}

      {merges.map((m) => (
        <div key={m.key} className="merge-ask small">
          <p>
            <b>Do these as one task?</b> Claude suggests combining{' '}
            {m.ids.map((id, n) => (
              <span key={id}>{n > 0 && (n === m.ids.length - 1 ? ' and ' : ', ')}<i>{byId.get(id)?.title}</i></span>
            ))}
            {' '}into one task, <i>{m.title}</i>.{m.why && <> {m.why}</>}
          </p>
          <details>
            <summary>What the combined task would ask for</summary>
            <p className="merge-prompt">{m.prompt}</p>
          </details>
          <p className="merge-actions">
            <button className="primary" onClick={() => onMerge(m.key, true)} title="Replace these tasks with the one combined task">Combine them</button>
            <button onClick={() => onMerge(m.key, false)} title="Leave the tasks as they are">Keep them separate</button>
            {autopilot.on && <span className="muted"> Autopilot leaves these tasks until you choose.</span>}
          </p>
        </div>
      ))}

      <div className={`tasks-list${picking ? ' picking' : ''}`}>
        {all.length === 0 && others.length === 0 && (
          <p className="muted small">
            Nothing here yet. Add things you'd like built; each one becomes its own new branch. Then let Claude plan the
            order, build them one by one yourself, or start autopilot.
          </p>
        )}
        {asking.length > 0 && (
          <>
            <h3 className="question-head">Claude has a question</h3>
            <ul>{asking.map((t) => row(t))}</ul>
          </>
        )}
        {drafts.length > 0 && (
          <>
            <h3 className="suggested-head" title="Tasks you saved to finish later. They are not planned or built, not even by autopilot, unless you add them to the list or pick them for autopilot yourself.">
              Drafts
            </h3>
            <p className="small muted suggested-hint">Left out of “Plan tasks” and autopilot{picking ? '' : ' (unless you pick them for it)'}.</p>
            <ul>{drafts.map((t) => row(t))}</ul>
          </>
        )}
        {suggested.length > 0 && (
          <>
            <h3 className="suggested-head" title="Claude noticed these while working on other tasks. They are not built, not even by autopilot, until you add them to the list.">
              Suggested by Claude
            </h3>
            <p className="small muted suggested-hint">Not built until you add them, not even by autopilot.</p>
            <ul>{suggested.map((t) => row(t))}</ul>
          </>
        )}
        {(building.length > 0 || others.length > 0) && (
          <>
            <h3>In progress</h3>
            <ul>
              {building.map((t) => row(t))}
              {others.map((w) => (
                <li key={`work-${w.branch}`} className="task building other-work">
                  <span className="task-body">
                    <button className="task-main" onClick={() => onShowBranch(w.branch)} title={`Show ${w.branch}, where Claude is working (not a task from this list)`}>
                      <span className="task-title">{w.title}</span>
                      <span className="task-meta">
                        <span className="task-status building"><span className="spinner" />{w.count ? `Claude working · ${w.count}` : 'Claude working'}</span>
                        {' · '}{w.branch}
                        {w.activity && <> · <span className="task-activity">{w.activity}</span></>}
                      </span>
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
        {waiting.length > 0 && (
          <>
            <h3>Up next</h3>
            <ul>{waiting.map((t, i) => row(t, i))}</ul>
          </>
        )}
        {failed.length > 0 && (
          <>
            <h3>Didn't finish</h3>
            <ul>{failed.map((t) => row(t))}</ul>
          </>
        )}
        {skipped.length > 0 && (
          <>
            <h3>Skipped by Claude</h3>
            <ul>{skipped.map((t) => row(t))}</ul>
          </>
        )}
        {finished.length > 0 && (
          <>
            <h3 className="finished-head">
              <button className="link" onClick={() => setShowFinished((s) => !s)}>
                {showFinished ? '▾' : '▸'} Done ({finished.length})
              </button>
              <button className="link" onClick={onClearFinished} title="Delete the finished tasks from this list for good; there is no undo. Their branches are not touched." aria-label={`Delete the ${finished.length} finished tasks from the list`}>Delete done</button>
            </h3>
            {showFinished && <ul>{finished.map((t) => row(t))}</ul>}
          </>
        )}
        {all.length > 0 && finished.length === 0 && skipped.length === 0 && (
          <p className="small muted nothing-finished">Nothing finished yet.</p>
        )}
      </div>
      {picking && startActions}
    </Window>
    {stopAsking}
    </>
  );
}
