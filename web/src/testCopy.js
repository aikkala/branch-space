// "Try in a test copy" on the page (see TestCopy.jsx and server/testCopy.js): what is said about the test copies the
// real Branch Space started. Each one is { branch, projectName, status, step, port, folder, error, startedAt }, status
// being 'preparing', 'running', 'failed' or 'stopped' (stopped, its folder still kept).

/** The address of the test copy on `port`, on the same computer name the page was opened with. */
export function testCopyUrl(port, loc = window.location) {
  return `${loc.protocol}//${loc.hostname}:${port}/`;
}

/** The test copy of `branch` among `copies`, or null. */
export const testCopyOf = (copies, branch) => (copies ?? []).find((c) => c.branch === branch) ?? null;

/** The test copies the top bar shows: the ones starting, running, or that didn't start (stopped ones only in their branch's panel). */
export const barCopies = (copies) => (copies ?? []).filter((c) => c.status !== 'stopped');

/** What the top bar says about a test copy, as { text, title }. */
export function barText(copy) {
  const where = copy.projectName ? ` of ${copy.projectName}` : '';
  if (copy.status === 'preparing') {
    return {
      text: `Test copy of ${copy.branch}: ${(copy.step ?? 'Getting ready').toLowerCase()}…`,
      title: `Getting a separate test copy of Branch Space ready from the branch ${copy.branch}${where}. Your Branch Space keeps running as it is.`,
    };
  }
  if (copy.status === 'failed') {
    return {
      text: `Test copy of ${copy.branch} didn't start`,
      title: 'Click to see why, and to remove it.',
    };
  }
  return {
    text: `Test copy: ${copy.branch}`,
    title: `A separate test copy of Branch Space runs the branch ${copy.branch}${where}, with its own saved things. ` +
      'Click to open it in a new tab. Projects you open there are the real ones: branches it makes and merges there are real.',
  };
}

/** The first paragraph of an error (a failed start adds the last lines the test copy printed after it). */
export const firstParagraph = (text) => String(text ?? '').split('\n\n')[0];

/** Plain words next to the two buttons, and the warning. */
export const TEST_COPY_NOTE = 'Safe: opens separately, in a new tab, with its own saved things. Your Branch Space keeps running as it is.';
export const SWITCH_NOTE = 'Your Branch Space itself restarts and runs this branch, until you go back.';
export const REAL_PROJECTS_NOTE = 'Projects you open in a test copy are the real ones: branches it makes and merges there are real.';
