// "Report an issue": what the page sends, depending on whether it is a problem or an idea and whether the person
// agreed to let Claude look at where the problem happened (see ReportIssue.jsx and server/report.js). Kept apart
// from the window so it can be tested.

/** The heading of the issue's section with the extra information (the same as DETAILS_HEADING in server/report.js). */
export const DETAILS_HEADING = '## Details from Branch Space';

/** Only a problem asks where it went wrong and whether Claude may look there; an idea never needs it. */
export function needsPlace(kind) {
  return kind === 'problem';
}

/**
 * What a chat request carries. `kind` is 'problem' or 'idea'; `share` is null (not asked yet), 'no' or 'yes';
 * `shared` the information gathered after a yes and `shareId` the copy of the commit's files that goes with it.
 * Only a yes on a problem sends them.
 */
export function chatRequest({ messages, writeNow = false, kind = null, share = null, shared = '', shareId = null }) {
  const out = { messages, writeNow };
  if (kind === 'problem' || kind === 'idea') out.kind = kind;
  if (needsPlace(kind) && share === 'yes' && shared && shared.trim()) {
    out.details = shared;
    if (shareId) out.share = shareId;
  }
  return out;
}

/** What asking for the information sends: only ever after a yes, for the branch and commit chosen (or neither). */
export function detailsRequest({ project = null, branch = null, commit = null } = {}) {
  return { consent: true, project, branch: branch || null, commit: (branch && commit) || null };
}

/** The heading of the issue's section with Claude's guess at the cause (the same as CAUSE_HEADING in server/report.js). */
export const CAUSE_HEADING = '## Likely cause';

/**
 * The issue text as it will appear on GitHub (without the closing line the server adds): the main part, then
 * Claude's guess at the cause and the extra information, those there are.
 */
export function fullIssueBody(body, details, cause = '') {
  let out = String(body ?? '').trim();
  for (const [heading, text] of [[CAUSE_HEADING, cause], [DETAILS_HEADING, details]]) {
    const t = String(text ?? '').trim();
    if (t) out = `${out}\n\n${heading}\n\n${t}`.trim();
  }
  return out;
}

/** The issue's extra information with the app log section (`log`, when attached) after it. */
export function withAppLog(details, log) {
  const d = String(details ?? '').trim();
  const l = String(log ?? '').trim();
  if (!l) return d;
  return d ? `${d}\n\n### App log and version\n\n${l}` : `### App log and version\n\n${l}`;
}
