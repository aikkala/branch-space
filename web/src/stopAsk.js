// What "Stop autopilot" (task list) and "Stop Claude" (branch panel) do, and when they ask first. Pure, so it is tested
// without the page (server/stopAsk.test.js). The server side (`stopRunning`, `andAutopilot`) switches autopilot off
// before it stops any job, so no new task starts in between.

/** The tasks autopilot is building now: on the list as building, with their branch. */
export function tasksBuilding(tasks) {
  return (tasks ?? []).filter((t) => t.status === 'building' && t.branch);
}

/** Whether autopilot is on and is building the task of `branch`. */
export function autopilotBuilds(autopilot, tasks, branch) {
  return !!autopilot?.on && (tasks ?? []).some((t) => t.branch === branch && t.status === 'building');
}

/**
 * "Stop autopilot" in the task list: stops it at once when it builds nothing; otherwise asks, naming what it builds.
 * Returns { ask: false } or { ask: true, title, text, both, only } (the dialog's question and its two buttons' short labels; the longer explanations are their hover texts).
 */
export function stopAutopilotAsk(building) {
  if (!building.length) return { ask: false };
  const one = building.length === 1;
  return {
    ask: true,
    title: 'Stop autopilot?',
    text: `Autopilot is building ${one ? building[0].title : `${building.length} tasks`}. Stop ${one ? 'it' : 'them'} too?`,
    both: 'Stop both',
    bothTitle: `Switch autopilot off, then stop ${one ? 'the task it is building' : `the ${building.length} tasks it is building`}. ${one ? 'It goes' : 'They go'} back on the list with ${one ? 'its' : 'their'} commits, and carr${one ? 'ies' : 'y'} on from ${one ? 'its branch' : 'their branches'} when autopilot is started again`,
    only: 'Only autopilot',
    onlyTitle: `${one ? 'The current task finishes' : 'The current tasks finish'}, and nothing new starts`,
  };
}

/** The request for each answer to the task list's question (see /api/tasks/autopilot): 'both' or 'only'. */
export function stopAutopilotRequest(choice) {
  return choice === 'both' ? { on: false, stopRunning: true } : { on: false };
}

/**
 * "Stop Claude" in the branch panel: stops at once unless autopilot builds this branch's task, then asks.
 * `building`: whether autopilot builds it (see autopilotBuilds).
 */
export function stopClaudeAsk(building) {
  if (!building) return { ask: false };
  return {
    ask: true,
    title: 'Stop Claude?',
    text: 'Autopilot is building this task. Stop autopilot too?',
    both: 'Stop both',
    bothTitle: 'Switch autopilot off, then stop Claude now, so no other task starts. The task goes back on the list with its commits, and carries on from its branch when autopilot is started again',
    only: 'Only this branch',
    onlyTitle: 'Claude stops now and the work done so far is kept. Autopilot stays on and moves on to the next task',
  };
}

/** What the branch panel's stop sends for each answer: [branch, andAutopilot] for onStop (see App.jsx stopTask). */
export function stopClaudeArgs(branch, choice) {
  return [branch, choice === 'both'];
}
