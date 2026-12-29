// The "Trying feature/x ▾" chip by the logo while Branch Space itself runs a branch or a PR to try it (see Trying.jsx):
// what it says, its colour, and the actions its small menu offers. One chip for both setups of "Try this branch":
// - the installed app, trying a branch of the customised copy (state.myVersion.trying, see server/myversion.js), with
//   the ways back to the person's version or the official one, and suggesting the branch to Branch Space;
// - the app run with "npm run self-host", trying a branch or a PR of its own project (state.update.tried), with the
//   way back to the main line.
// Pure, so the page (MyVersion.jsx's TryingChip) and the tests share it.

/**
 * What the self-hosted app's chip says about what it tries, as { lead, name, tail, short, state, title }; null when
 * it runs the main line (or isn't self-hosted). `state` is 'trying' or 'done' (a tried PR was accepted or closed, or
 * the tried branch is in the main line now: going back loses nothing).
 */
export function triedText(update, { defaultBranch, prs = {} }) {
  const t = update?.tried;
  if (!update?.canSwitch || !t || (t.kind === 'branch' && t.branch === defaultBranch)) return null;
  const name = t.label;
  if (t.kind === 'pr' && t.prState === 'merged') {
    return { lead: '', name, tail: ' was accepted', short: 'Accepted', state: 'done', title: `The PR the app is trying has been accepted into ${t.base ?? defaultBranch}, so ${defaultBranch} has it now.` };
  }
  if (t.kind === 'pr' && t.prState === 'closed') {
    return { lead: '', name, tail: ' was closed', short: 'Closed', state: 'done', title: `The PR the app is trying was closed without being accepted.` };
  }
  if (t.kind === 'branch' && t.merged) {
    return { lead: '', name, tail: ` is in ${defaultBranch} now`, short: 'Merged', state: 'done', title: `Everything on ${name} is in ${defaultBranch} now.` };
  }
  const following = t.kind === 'branch' && prs[t.branch]?.state === 'open' && prs[t.branch].runApp;
  return {
    lead: 'Trying ',
    name,
    tail: '',
    short: 'Trying',
    state: 'trying',
    title: `The app itself is running from ${t.kind === 'pr' ? `the code of ${name}` : `the branch ${name}`}, not ${defaultBranch}` +
      `${following ? ', and follows it until its PR is accepted' : ''}.`,
  };
}

/**
 * The chip, or null when nothing is being tried:
 * { kind: 'mine' | 'self', lead, name, tail, short, state, title, actions: [{ id, label, title, blocked }] }.
 * - `lead` + `name` + `tail` is what it says ("Trying " + "feature/x"); the name may be cut short on the page, so
 *   `title` (its hover text) has it in full. `short` is the one word it says on a phone ("Trying", "Merged", …).
 * - `state`: 'trying', 'merged' (the tried branch is in the person's version now), 'removed' (the branch was removed
 *   from the customised copy) or 'done' (self-hosted: what it tries is in the main line now, or the PR was closed).
 * - `actions`, the menu's: 'mine' (back to my version), 'official' (back to the official version), 'main' (self-hosted:
 *   back to the main line) and 'suggest' (suggest the tried branch to Branch Space). `blocked` is why the server won't
 *   switch right now (shown as hover text, the action disabled). None while the app waits to switch or restarts
 *   (the update button says so then and can cancel it): the chip is then a plain tag.
 * `triedSuggestion`: the suggestion already made from the tried branch, if any (then it isn't offered again).
 */
export function tryingChip({ myVersion, update, customisation = null, defaultBranch, prs = {}, triedSuggestion = null }) {
  const waiting = !!(update?.pending || update?.restarting);
  const t = myVersion?.trying;
  if (t) {
    const name = t.branch ?? 'a branch';
    const toMine = t.from === 'mine' || !!t.merged;
    const noSwitch = myVersion.blocked?.switch ?? null;
    const noBack = myVersion.blocked?.back ?? null;
    const text = t.merged
      ? { lead: '', tail: ' is in your version now', short: 'Merged', state: 'merged', title: `${name} is merged into the main line of your customised copy now, so your version has it.` }
      : t.gone
      ? { lead: '', tail: ' was removed', short: 'Removed', state: 'removed', title: `${name} was removed from your customised copy.` }
      : { lead: 'Trying ', tail: '', short: 'Trying', state: 'trying', title: `Branch Space is running the code on the branch ${name} of your customised copy, to try it before it is merged: not your version, and not the official one.` };
    const actions = [];
    if (!waiting) {
      if (toMine) {
        actions.push({
          id: 'mine',
          label: 'Back to my version',
          title: t.merged
            ? `Run your version again (the main line of your customised copy), which has ${name} now.`
            : 'Stop trying this branch and run your version again (the main line of your customised copy).',
          blocked: noSwitch,
        });
      }
      actions.push({ id: 'official', label: 'Back to the official version', title: 'Stop trying this branch and run the official Branch Space again.', blocked: noBack });
      if (customisation && t.branch && !t.gone && !triedSuggestion) {
        actions.push({
          id: 'suggest',
          label: `Suggest ${name} to Branch Space`,
          title: `Offer the changes on ${name} to the official Branch Space, so everyone can have them. You see and can change what is sent first.`,
          blocked: null,
        });
      }
    }
    return { kind: 'mine', name, ...text, actions };
  }
  const self = triedText(update, { defaultBranch, prs });
  if (!self) return null;
  const actions = waiting ? [] : [{ id: 'main', label: `Back to ${defaultBranch}`, title: `Run the app from ${defaultBranch} again, with the same projects open.`, blocked: null }];
  return { kind: 'self', ...self, actions };
}
