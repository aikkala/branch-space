// "Report an issue": what the page sends, depending on whether the person agreed to share recent information about
// what happened (see ReportIssue.jsx and server/report.js). Kept apart from the window so it can be tested.

/** The heading of the issue's section with the extra information (the same as DETAILS_HEADING in server/report.js). */
export const DETAILS_HEADING = '## Details from Branch Space';

/**
 * What a chat request carries. `share` is null (not asked yet), 'no' or 'yes'; `shared` the information gathered
 * after a yes. Only a yes sends it.
 */
export function chatRequest({ messages, writeNow = false, share = null, shared = '' }) {
  const out = { messages, writeNow };
  if (share === 'yes' && shared && shared.trim()) out.details = shared;
  return out;
}

/** What asking for the information sends: only ever after a yes. */
export function detailsRequest({ project = null, branch = null } = {}) {
  return { consent: true, project, branch };
}

/** The issue text as it will appear on GitHub (without the closing line the server adds). */
export function fullIssueBody(body, details) {
  const b = String(body ?? '').trim();
  const d = String(details ?? '').trim();
  return d ? `${b}\n\n${DETAILS_HEADING}\n\n${d}`.trim() : b;
}
