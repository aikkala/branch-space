// Claude may stop a task part-way to ask the person something (see QUESTION_RULES in server/jobs.js). Its job then
// waits with the status 'question'; the work so far stays on the branch, and meanwhile autopilot goes on with other
// tasks. Once the person answers (or lets Claude decide), Claude carries on on the same branch: it resumes its own
// conversation with the answer (answerMessage), or, if that can't be picked up, gets the task again with every
// question and answer so far (answerPrompt).
// The question is shown in the branch's chat (see Chats.askQuestion in server/chat.js), where the person may talk it
// over first; chat messages never count as the answer, only the answer button does, and the talk goes along with it.

export const QUESTION_MARK = 'QUESTION:';
/**
 * What a plain task is told about stopping to ask a question. `store`: the folder where its pictures go (Branch
 * Space's evidence storage, outside the project), or null when there is none; then it asks in text only.
 */
export function questionRules({ store = null } = {}) {
  const lines = [
    '',
    'You may stop and ask the person a question instead of guessing, but only when the answer really matters: the',
    'request can be read in clearly different ways that lead to different results, or a choice is needed that only',
    'they can make (e.g. what something should say or look like, or whether to remove something), and no sensible',
    'default exists. Small choices you can make yourself. Before asking, do the parts that don\'t depend on the answer',
    'and commit them. To ask: commit what you have, and make the last line of your final message',
    `\`${QUESTION_MARK} <your question, in plain language without code or jargon; offer the options you see>\`.`,
    'The question may go on over the next lines (for example a short list of the options).',
  ];
  if (store) {
    lines.push(
      'Pictures: when seeing something would really help the person decide (for example screenshots of two design',
      'options), and you can actually run the app here and take screenshots, save them in',
      `\`${store}\` and put each one in your question on a line of its own as \`![what it shows](file-name.png)\`.`,
      'Only use screenshots you really took of the running app. If you cannot run the app, ask in text only.',
    );
  }
  lines.push(
    'The person may first talk your question over in a chat; you will get their answer (with that conversation) in',
    'this same conversation, and carry on from where you stopped.',
  );
  return lines;
}

const PICTURE_FILE = /\.(png|jpe?g|gif|webp|bmp|avif)$/i;

/**
 * Take the pictures out of Claude's question: `![what it shows](file-name.png)` for files it saved in the branch's
 * storage (`stored`: the names there). Returns { text: the question without them, pictures: [{ name, caption }] }.
 * A picture that isn't in the storage is dropped (only its caption, if any, is kept in the text).
 */
export function questionPictures(question, stored = []) {
  const names = new Set(stored.map((f) => (typeof f === 'string' ? f : f?.name)).filter(Boolean));
  const pictures = [];
  const text = String(question ?? '').replace(/!\[([^\]\n]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g, (whole, caption, target) => {
    let name = target;
    try {
      name = decodeURIComponent(target);
    } catch {
      /* keep as written */
    }
    name = name.split(/[\\/]/).pop();
    caption = caption.trim();
    if (names.has(name) && PICTURE_FILE.test(name)) {
      if (!pictures.some((p) => p.name === name)) pictures.push({ name, caption: caption || null });
      return '';
    }
    return caption ? `(${caption})` : '';
  });
  return {
    text: text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim(),
    pictures,
  };
}

const MAX_TALK = 12000;

/**
 * The chat about a question before it was answered (`talk`: [{ role: 'user' | 'claude', text }]), as text for
 * Claude, or '' when there was none.
 */
export function talkText(talk = []) {
  const said = (talk ?? []).filter((m) => (m.role === 'user' || m.role === 'claude') && String(m.text ?? '').trim());
  if (!said.length) return '';
  let text = said.map((m) => `${m.role === 'user' ? 'Person' : 'Claude (in the chat)'}: ${String(m.text).trim()}`).join('\n\n');
  if (text.length > MAX_TALK) text = `…${text.slice(-MAX_TALK)}`;
  return text;
}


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

/** The questions and answers so far (with any chat about them before the answer), as text for Claude. */
function exchange(questions) {
  return questions
    .map((q, i) => {
      const lines = [`Question ${questions.length > 1 ? `${i + 1} ` : ''}you asked: ${q.question ?? '(not kept)'}`];
      if (q.talk) lines.push(`Before answering, the person talked it over in the chat:\n${q.talk}`);
      lines.push(`Answer: ${q.answer}`);
      return lines.join('\n');
    })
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

/**
 * The message that carries on Claude's own saved conversation with the person's answer. `talk`: the chat about the
 * question before the answer (see talkText), so Claude knows what was said there.
 */
export function answerMessage(job, answer, talk = '') {
  return [
    ...(talk ? [`Before answering, the person talked your question over in the chat (where nothing was changed):\n\n${talk}`] : []),
    `The person answered your question:\n\n${answer}`,
    `You are still on branch \`${job.branch}\`, and everything you did so far is there (anything you had not ` +
      'committed yet was saved in a commit). Carry on with the task from where you stopped, commit your work, and end ' +
      'with the short plain-language summary as before.',
  ].join('\n\n');
}
