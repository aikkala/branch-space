// What the start screen's customisation card says and offers (see CustomiseCard in Customise.jsx). One card for the whole
// story: not customising, customising, running your own version, trying a branch of it, and a suggestion accepted.
// Pure, tested in server/customiseCard.test.js.
//
// `customisation` comes from the launcher ({ inProgress, name, path, startedAt, running, suggestion, suggestions }, or
// null when the app can't make one: a test copy), `myVersion` from /api/update/my-version ({ running, accepted,
// trying: { branch }, blocked: { back } }, or null).

/** The button's text: start a customisation, or carry on with the one in progress. */
export const customiseLabel = (customisation) =>
  customisation?.inProgress ? 'Continue customising Branch Space' : 'Customise Branch Space…';

/** Whether a suggestion sent from a customisation is waiting for review (starting another isn't recommended then). */
export const suggestionWaiting = (customisation) => customisation?.suggestion?.state === 'waiting';

const startedOn = (customisation) =>
  customisation?.startedAt ? `Started ${new Date(customisation.startedAt).toLocaleDateString()}. ` : '';

/**
 * Which stage the card is in, with its heading, state line and buttons; null when there is nothing to show (the app
 * can't customise itself and doesn't run a customised version).
 *
 * `kind`: 'start' | 'customising' | 'running' | 'trying' | 'accepted'. `running`: the app runs a customised version or
 * a branch of it (the card then keeps the warning colour). `buttons`: { id, label, primary?, danger? } in order, the
 * first one primary: 'customise' (start one, or carry on with the one in progress), 'carryOn', 'openCopy', 'discard',
 * 'back'. Buttons that need the customised copy are only there while it exists.
 */
export function customisationCardState(customisation, myVersion) {
  const running = !!myVersion?.running;
  if (!customisation && !running) return null;
  const inProgress = !!customisation?.inProgress;
  const carryOn = { id: 'carryOn', label: customiseLabel(customisation) };
  const discard = { id: 'discard', label: 'Discard this customisation', danger: true };
  const back = { id: 'back', label: 'Go back to the official version' };
  const first = (buttons) => buttons.map((b, i) => (i === 0 ? { ...b, primary: true } : b));

  if (running && myVersion.trying) {
    return {
      kind: 'trying', running, heading: `Branch Space is trying the branch ${myVersion.trying.branch ?? ''}`.trim(),
      text: 'A branch of your customised copy, not the official version. Open your customised copy to go back to your version.',
      buttons: first([...(inProgress ? [{ id: 'openCopy', label: 'Open your customised copy' }] : []), back]),
    };
  }
  if (running && myVersion.accepted) {
    return {
      kind: 'accepted', running, heading: 'Your changes are now part of the official Branch Space',
      text: 'You can switch back to the official version without losing them.',
      // Another customisation can be started once the finished one is gone; while it is there, it is opened to finish it.
      buttons: first([{ ...back, label: 'Switch to the official version' }, ...(customisation ? [inProgress ? carryOn : { id: 'customise', label: customiseLabel(customisation) }] : [])]),
    };
  }
  if (running) {
    return {
      kind: 'running', running, heading: 'You are running your own version of Branch Space',
      text: 'Branch Space is running the version from your customised copy, not the official one.',
      buttons: first([...(inProgress ? [carryOn] : []), back, ...(inProgress ? [discard] : [])]),
    };
  }
  if (inProgress) {
    return {
      kind: 'customising', running, heading: 'You are customising Branch Space',
      text: `${startedOn(customisation)}Carry on where you left off. When you're done, it can be suggested to the official Branch Space.`,
      buttons: first([carryOn, discard]),
    };
  }
  return {
    kind: 'start', running, heading: 'Help make Branch Space better',
    text: 'Change how Branch Space itself works: describe what you\'d like, and Claude builds it, in a copy of Branch Space kept just for this.',
    buttons: first([{ id: 'customise', label: customiseLabel(customisation) }]),
  };
}
