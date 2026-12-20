import { blankSecrets } from './secrets.js';

// Files Claude makes for the person (a PowerPoint deck, a report, a chart), without a branch: the words side of it. How
// Claude in a chat offers it (a ```make-files block), what the Claude that makes the files is told, how its last message
// is read, and what the chat's Claude is told about the files made so far. The work itself is in deliverables.js.

/** The longest description (or asked-for change) a run may have, and the longest name. */
export const MAX_REQUEST = 20_000;
export const MAX_NAME = 80;
/** How often Claude may fix and look again within one run before it stops and says what still isn't right. */
export const MAX_ROUNDS = 3;
/** Known problems kept of one run. */
const MAX_PROBLEMS = 10;

/** The name of what is made as Claude (or the person) wrote it, as one short line, or ''. */
export const cleanName = (name) => String(name ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/[*_`"“”]+/g, '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME).trim();

const HEADER = /^\s*\**(name|title|change|from run|console)\**\s*:\s*\**\s*(.*?)\s*\**\s*$/i;

/**
 * A ```make-files block Claude wrote in a chat, read into { name, prompt, change, fromRun, toConsole }: what it is called,
 * the description of what to make (or to change), which of the existing ones to change (its number, or null for a new
 * one), the run to start from (null: the latest), and whether it goes straight to the Console. Its "Name: …" lines come
 * first, the description after them. Null when there is no description, or no name for a new one.
 */
export function makeBlock({ info = '', body = '' }) {
  const lines = String(body).split('\n');
  const said = {};
  let at = 0;
  for (; at < lines.length; at++) {
    if (!lines[at].trim()) {
      if (Object.keys(said).length) break;
      continue;
    }
    const m = HEADER.exec(lines[at]);
    const key = m?.[1].toLowerCase();
    if (!m || key in said || (key === 'title' && 'name' in said)) break;
    said[key] = m[2];
  }
  const prompt = lines.slice(at).join('\n').trim();
  const number = (v) => {
    const n = Number(/\d+/.exec(String(v ?? ''))?.[0]);
    return Number.isInteger(n) && n > 0 ? n : null;
  };
  const change = number(said.change);
  // (A change it meant, without a number to go by, isn't quietly made something new.)
  if (said.change !== undefined && change === null) return null;
  const name = cleanName(said.name ?? said.title);
  if (!prompt || prompt.length > MAX_REQUEST || (!name && change === null)) return null;
  return {
    name, prompt, change, fromRun: change === null ? null : number(said['from run']),
    toConsole: /^(yes|true|1|on)\b/i.test(said.console ?? '') || /(^|\s)console(\s|$)/i.test(info),
  };
}

/** The block's name, and how it is read (see takeBlocks in chatBlocks.js). */
export const MAKE_BLOCKS = { 'make-files': makeBlock };

/** How Claude in a chat offers to have files made, and when (see makeBlock). */
export function makeHowTo() {
  return [
    'You can also have files made for the person: a PowerPoint deck, a report, a spreadsheet, a chart, a one-page summary.',
    'Another Claude makes them in a scratch folder with its own copy of the project to read and run things from; no branch',
    'is made, nothing in the project changes, and the person gets the files on a card here. Use this only for one-off files',
    'to hand to the person. Anything that should become part of the project (its code, its docs, its own files) is a task,',
    'not this, and so is anything that should be kept up to date with the project. When the person asks for such a file, or',
    'agrees to your offer, put this block in your reply:',
    '\n```make-files\nName: <a short name, for example: Q4 results deck>\n\n<what to make and from what>\n```\n',
    'The Claude that makes it sees nothing of this chat, so the description must stand on its own: what kind of file, for',
    'whom and what for, what goes in it (the facts, numbers and wording agreed here), which files of the project it comes',
    'from, how long, and the language and style if that matters. The app shows the person a card and nothing starts until',
    'they press Start, so say in a sentence what will be made, never that it is being made or ready. Add a line',
    '`Console: yes` under the name when the person asks to have it in the Console. To change files made earlier, use the',
    'same block with `Change: <its number>` instead of a name, and a description of only what should be different; you are told',
    'the ones there are, with their numbers and runs, with each message. Each change is a new run that starts from the',
    'files of the latest finished run; add a line `From run: <number>` to start from an earlier one ("go back to run 2 and',
    'only change the title"). Never make a new one when the person wants a change to one that is there.',
    'When the files are finished, or could not be, the app asks you to say so here by yourself, so you may tell the person',
    'they will hear from you.',
  ].join(' ');
}

/**
 * What the chat's Claude is told in place of the person's message when runs that made files have ended (`runs`: [{ n: the
 * number of the files, name, run, status }]) and it replies by itself (see Chats.replyByItself); madeNote says the rest.
 */
export function filesEndedText(runs) {
  const each = runs.map((r) => `"${r.name}" (number ${r.n}, run ${r.run}) ${r.status === 'done' ? 'is finished' : 'ended without being finished'}`);
  return [
    `(This is not a message from the person. Of the files you had made for them, ${each.join('; ')} (see above, where it is`,
    'marked as new to you), and Branch Space asked you to reply by itself so the person hears it without having to ask. Write',
    'them a short note, one to three concise sentences: what is ready, or that it did not work out and why, and',
    'what they should know about it (a known problem, that its look was not checked, something it needs). Never say more than',
    'what was reported. The files are already on their card with buttons to open them, so give no paths and do not repeat the',
    'whole summary. Offer a change only when something clearly needs one: nothing starts until the person presses Start.)',
  ].join(' ');
}

/** Somebody's words set apart for Claude. */
const quoted = (text) => `"""\n${String(text ?? '').trim()}\n"""`;

/**
 * Standing instructions for the Claude that makes the files. `folders`: { scratch, project, files, work, previews } (full
 * paths); `branch`, `sha`: the version its copy of the project is; `helpers`: what findHelpers() found; `env`: how the
 * project's code runs, in a sentence; `missing`: things the person usually has beside the project that were left out.
 */
export function makeSystemPrompt({ folders, branch = null, sha = null, helpers = {}, env = '', left = [] }) {
  const has = (name, what, path) => `- ${what}: ${path ? `yes (\`${path}\`)` : 'NOT on this computer'}`;
  return [
    'You make one or more finished files (a slide deck, a report, a chart, …) to hand to a person who uses Branch Space, an',
    'app for developers, who may not read every file you make. They approved this request once and are not there to answer: never ask a question,',
    'make sensible choices, and say which ones matter in your last message.',
    '',
    `You work in a scratch folder made for this request, \`${folders.scratch}\` (the current folder). In it:`,
    `- \`project/\`: a separate copy of the person's project${branch ? `, branch \`${branch}\`` : ''}${sha ? ` at ${sha.slice(0, 7)}` : ''}. Read it and run things in it as you need. It is thrown away afterwards: nothing you change there comes back to the project, so never commit, push or branch there.`,
    '- `files/`: the finished files, and nothing else: no scripts, drafts or notes. Give them names the person will recognise. Whatever is here when you end is handed over.',
    '- `work/`: your scripts, sources and drafts. Keep what made the files here (for example the script that writes the deck): it is kept for when the person asks for a change.',
    '- `previews/`: pictures of the finished files, for the person to see in the app (see below).',
    'Never write, move or delete anything outside this scratch folder, and leave the person\'s own project folder alone.',
    ...(env ? ['', `About running the project's code (in \`project/\`): ${env}`] : []),
    ...(left.length ? ['', `These are beside the person's project but too big to copy here, so anything that needs them can't be run: ${left.map((p) => `\`${p}\``).join(', ')}.`] : []),
    '',
    'Installing: you may not install software on this computer: no system packages (apt, dnf, brew, winget, …), no sudo, no',
    'global packages (`npm install -g`, `pip install`, `cargo install`, `go install`, `gem install`, …), nothing into an environment',
    'the person uses, unless their request itself says you may.',
    'A library you only need to make the files (such as python-pptx) may go inside this scratch folder: a virtual',
    'environment in `work/` for Python, `npm install` in `work/` for Node, and so on. If something essential is missing and you can\'t do',
    'without it, make nothing up: end with a NEEDS line (see below).',
    '',
    'Programs found on this computer for looking at the result:',
    has('office', 'LibreOffice (turns decks and documents into PDF, with --headless --convert-to pdf)', helpers.office),
    has('pdf', 'pdftoppm (turns PDF pages into pictures)', helpers.pdf),
    has('browser', 'a browser that can take pictures of a web page (--headless --screenshot)', helpers.browser),
    '',
    'Check your work before you end: make the file, turn the finished file into pictures where you can (each slide or page),',
    'open the pictures with the Read tool and really look: text that runs out of its box or off the page, things on top of',
    'each other, unreadable colours or sizes, empty or repeated pages, charts without labels; and check numbers against',
    `where they came from. Fix what is wrong, make the pictures again and look again, at most ${MAX_ROUNDS} such rounds. Then stop and say`,
    'honestly what still isn\'t right. Run LibreOffice with a profile of its own, so it works while the person has it open:',
    '`-env:UserInstallation=file://<this scratch folder>/work/lo-profile`. If a program for looking is missing, try another',
    'way; if there is none, say that you could not check how it looks. Never say or suggest the result looks right when you',
    'did not see it. Last, put the pictures of the finished version in `previews/` as PNG or JPG, numbered in order',
    '(`slide-01.png`, `slide-02.png`, …), at most 30, about 1200 pixels wide.',
    '',
    'End with a short, concise message, with no code or paths (the files are on their card): what you made or changed and the one or two',
    'choices the person should know about, in at most five short sentences. After it, each on a line of its own:',
    '- `CHECKED: <how you looked at the finished result>`, or `NOT-CHECKED: <why you could not see how it looks>`. Always exactly one of the two.',
    '- `KNOWN-PROBLEM: <what still isn\'t right>` for each thing you know is not right (none when there is none).',
    '- `NEEDS: <what is missing, and what the person can do about it>` only when you could not make the file because of it.',
  ].join('\n');
}

/**
 * What the Claude that makes the files is asked in one run. `name`, `request`: what it is called and what is asked now;
 * `first`: the first run; `base`: the run whose files lie in `files/` ({ n, files: [names] }), or null; `latest`: the number
 * of the run before this one (so it hears when the person went back); `retry`: carrying on with a run that stopped part-way
 * (why it did); `history`: the runs that led here, oldest first ([{ n, request, summary }]), when its own conversation can't
 * be picked up; `attached`: what is said about attached files.
 */
export function makePrompt({ name, request, base = null, latest = null, retry = null, history = null, attached = '' }) {
  const parts = [];
  if (history?.length) {
    parts.push(`You made this for the person earlier, but that conversation can't be opened any more. It is called "${name}". What was asked and what you reported, oldest first:`);
    for (const h of history) parts.push(`Run ${h.n}, asked for:\n${quoted(h.request)}${h.summary ? `\nYou reported:\n${quoted(h.summary)}` : ''}`);
  }
  if (retry) {
    parts.push(
      `${history ? 'The request now is' : 'Carry on with this request'}, called "${name}":\n${quoted(request)}`,
      `Your last attempt at it ended before it was finished (${retry}). \`files/\` and \`work/\` hold what you had by then, \`project/\` is a fresh copy. Finish it.`,
    );
  } else if (base) {
    const back = latest && latest !== base.n;
    parts.push(
      `The person asks for a change to "${name}":\n${quoted(request)}`,
      `\`files/\` holds a fresh copy of the finished files of run ${base.n}${base.files?.length ? ` (${base.files.map((f) => `\`${f}\``).join(', ')})` : ''}, and \`work/\` what you kept from it.`
        + `${back ? ` The person went back to run ${base.n} on purpose: anything done in later runs doesn't count.` : ''}`
        + ' Change only what was asked and leave the rest as it is; the person may have edited the files themselves, so look at them first. Keep the file names unless the change is about them.',
    );
  } else if (history || latest) {
    parts.push(`The person now asks, for "${name}":\n${quoted(request)}`, 'There are no finished files yet; `work/` holds what you kept, if anything.');
  } else parts.push(`Make this for the person. It is called "${name}".\n\n${String(request).trim()}`);
  if (attached) parts.push(`(${attached})`);
  parts.push('Check the finished result as you were told, and end with your short message and its CHECKED or NOT-CHECKED line.');
  return parts.join('\n\n');
}

/**
 * Claude's last message of a run, read into { summary: its own words without the marked lines, checked, notChecked, needs:
 * the text after each mark or null, problems: [the known problems] }. The marks may be dressed up in Markdown.
 */
export function readResult(text) {
  const out = { summary: '', checked: null, notChecked: null, needs: null, problems: [] };
  const kept = [];
  for (const line of String(text ?? '').split('\n')) {
    const m = /^[\s>*_`#-]*(CHECKED|NOT[- ]CHECKED|KNOWN[- ]PROBLEM|NEEDS)[*_`]*\s*:[*_`]*\s*(.*)$/.exec(line);
    if (!m) {
      kept.push(line);
      continue;
    }
    const said = m[2].replace(/^[*_`\s]+|[*_`\s]+$/g, '').slice(0, 1000);
    const mark = m[1].replace(' ', '-');
    if (mark === 'KNOWN-PROBLEM') {
      if (said && !/^none\b[.\s]*$/i.test(said) && out.problems.length < MAX_PROBLEMS) out.problems.push(said);
    } else if (mark === 'NEEDS') out.needs = said && !/^(none|nothing)\b[.\s]*$/i.test(said) ? said : out.needs;
    else if (mark === 'CHECKED') out.checked = said || 'It looked at the finished result.';
    else out.notChecked = said || 'It didn\'t say why.';
  }
  out.summary = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return out;
}

const clip = (text, max) => {
  const s = String(text ?? '').trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
};

/** How a run ended (or stands), for the chat's Claude. */
export function runState(r) {
  switch (r.status) {
    case 'running': return 'BEING MADE RIGHT NOW';
    case 'done': return `finished${r.files?.length ? `: ${r.files.map((f) => `"${f.path}"`).join(', ')}` : ''}`;
    case 'stopped': return 'stopped by the person before it finished';
    case 'interrupted': return 'cut off because Branch Space was closed or restarted';
    default: return `did not finish${r.error ? `: ${clip(r.error, 300)}` : ''}`;
  }
}

/**
 * What Claude in a chat is told with each message about the files made so far (`list`: [{ n, name, branch, where: 'this
 * chat' or 'the Console, tab 3', closed, folder, runs: [{ n, request, from, status, files, summary, problems, notChecked,
 * needs, error, fresh }] }]), so it can name which one to change, and about what it offered that the person hasn't
 * started (`waiting`: names) or turned down since (`declined`: names). '' when there is nothing to say.
 */
export function madeNote(list = [], { waiting = [], declined = [] } = {}) {
  const parts = [];
  if (list.length) {
    const each = list.map((d) => {
      const runs = d.runs.slice(-8);
      const lines = runs.map((r) => {
        const last = r === d.runs.at(-1);
        const about = [
          last && r.summary ? ` It reported: ${clip(r.summary, 1200)}` : '',
          last && r.problems?.length ? ` Known problems: ${r.problems.map((p) => clip(p, 300)).join('; ')}.` : '',
          last && r.notChecked ? ` How it looks was not checked: ${clip(r.notChecked, 300)}` : '',
          r.needs ? ` It needs: ${clip(r.needs, 300)}` : '',
        ].join('');
        return `- Run ${r.n}${r.from ? `, started from run ${r.from}` : ''}, asked: "${clip(r.request, last ? 600 : 160).replace(/\s+/g, ' ')}": ${runState(r)}.${about}${r.fresh ? ' (This is new to you.)' : ''}`;
      });
      return `${d.n}. "${d.name}" (in ${d.where}${d.closed ? ', closed' : ''}, from branch \`${d.branch}\`)${d.folder ? `, its files are in ${d.folder}` : ''}:\n${d.runs.length > runs.length ? `- (${d.runs.length - runs.length} earlier runs)\n` : ''}${lines.join('\n')}`;
    });
    parts.push(
      '(Files you had made for the person, by the number to use in a ```make-files block\'s "Change:" line. This is how each stands at the moment of this message. '
        + `You can read the files with the Read tool when asked about them, but only a new run changes them.\n\n${blankSecrets(each.join('\n\n'))})\n`,
    );
  }
  if (waiting.length) parts.push(`(Files you offered to make that the person hasn't started: ${waiting.map((n) => `"${n}"`).join(', ')}. The card still waits in the chat.)\n`);
  if (declined.length) parts.push(`(The person chose not to have these made: ${declined.map((n) => `"${n}"`).join(', ')}.)\n`);
  return parts.join('\n');
}
