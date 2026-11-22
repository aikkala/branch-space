// Claude may stop a task part-way to ask the person something (see QUESTION_RULES in server/jobs.js). Its job then
// waits with the status 'question'; the work so far stays on the branch, and meanwhile autopilot goes on with other
// tasks. Once the person answers (or lets Claude decide), Claude carries on on the same branch: it resumes its own
// conversation with the answer (answerMessage), or, if that can't be picked up, gets the task again with every
// question and answer so far (answerPrompt).

export const QUESTION_MARK = 'QUESTION:';

/** What Claude is told when the person leaves the choice to it. */
export const LET_CLAUDE_DECIDE = 'Decide for yourself: pick what you think is best, note your choice in your summary, and carry on.';

/**
 * The question Claude asks, from its final message: the text after the last `QUESTION:` line (Claude's own markdown,
 * like **QUESTION:** or a leading "- ", is allowed; the question may go on over the next lines, e.g. a list of
 * options), or null when it didn't ask anything.
 */
export function questionFrom(summary) {
  if (!summary) return null;
  const lines = String(summary).split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(/^[\s>*_`#-]*QUESTION[*_`]*\s*:[*_`]*\s*(.*)$/);
    if (!m) continue;
    const text = [m[1], ...lines.slice(i + 1)]
      .join('\n')
      .replace(/[*_`]+\s*$/, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return text || null;
  }
  return null;
}

/** The questions and answers so far, as text for Claude. */
function exchange(questions) {
  return questions
    .map((q, i) => [`Question ${questions.length > 1 ? `${i + 1} ` : ''}you asked: ${q.question ?? '(not kept)'}`, `Answer: ${q.answer}`].join('\n'))
    .join('\n\n');
}

/**
 * What Claude is asked when its saved conversation can't be resumed after an answer: the original task, a note that
 * the work so far is on this branch, and every question and answer so far.
 */
export function answerPrompt(job) {
  return [
    String(job.prompt).trim(),
    '',
    '---',
    `Earlier you worked on this task on this same branch (\`${job.branch}\`) and stopped to ask the person something. ` +
      'The work done so far is already here, so look at it first (git log, the code, the tests) and finish the task ' +
      'from there instead of starting over.',
    '',
    exchange(job.questions ?? []),
  ].join('\n');
}

/** The message that carries on Claude's own saved conversation with the person's answer. */
export function answerMessage(job, answer) {
  return [
    `The person answered your question:\n\n${answer}`,
    `You are still on branch \`${job.branch}\`, and everything you did so far is there (anything you had not ` +
      'committed yet was saved in a commit). Carry on with the task from where you stopped, commit your work, and end ' +
      'with the short plain-language summary as before.',
  ].join('\n\n');
}
