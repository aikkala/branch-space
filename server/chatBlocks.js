// The blocks in Claude's chat reply that the app acts on (```task, ```task-edit, ```task-remove, ```issue, ```project-issue, ```run,
// ```when-done, …) are found here, in one pass over the reply, the same way for every kind.
//
// A block opens only with a fence at the start of a line (up to 3 spaces in front): three or more backticks, then its
// name and any details (`console="tests"`), with no backticks after them. It closes only with a line holding nothing
// but a fence at least as long as the one that opened it. So backticks in the middle of a sentence never open or close
// anything, and a longer fence (````task) can hold a quoted ```run block. A named block quoted inside another one with
// a fence of the same length (```run … ``` inside ```task-edit … ```) is also kept inside it: its closing line closes
// the quoted block, not the outer one. A block left open at the end of the reply ends there.
//
// Everything inside a block is that block's own text: a block written inside another one is never acted on by itself.
// Ordinary code blocks (```js, or no name, and ~~~ ones) are found too, so blocks inside them are left alone, and stay
// in the reply.
//
// One repair, for action blocks only (ACTION_BLOCKS, and any others given to takeBlocks): Claude sometimes puts a code
// block with a bare opening fence (``` then a traceback) inside a ```task or ```issue opened with three backticks, so
// the inner opener looks like the block's end and the rest leaks into the reply (issue #37). So after an action block's end, the lines up
// to the next action block (or the end of the reply) are looked at: their bare fence lines (only backticks, at least as
// long as the block's fence), leaving out those that close a named block (```bash … ```). If there is an even number of
// them, more than none, the "end" was really an inner opener: the block goes on to the last of them, and is marked
// `repaired` so its card can say to check where it ends. (Fences alone can't tell this from an action block followed by
// a bare ordinary code block; that is why Claude is told to give every code block a language, see QUOTE_BLOCK_NOTE.)
//
// Blocks holding a command to run (COMMAND_BLOCKS: ```run, ```job, ```when-done, …) never get that guess: an approved
// command must never run the prose and code written after it. Their one repair is for a here-document (cat <<'EOF')
// whose text holds bare fences: a fence line inside its body is only text, so when the block's "end" falls inside a
// here-document opened in the block, it goes on to the first closing fence after the here-document's own end line
// (see heredocEnd). Without such a here-document the block ends where it closed.

const OPEN = /^( {0,3})(`{3,})[ \t]*([^`]*)$/;
const CLOSE = /^ {0,3}(`{3,})[ \t]*$/;
/**
 * A ~~~ fence opening an ordinary code block (Markdown's other kind), with at most a language after it, as the page shows
 * one (see FENCE in web/src/markdown.js): what is inside it is never a block of its own.
 */
const TILDE_OPEN = /^( {0,3})(~{3,})[ \t]*([\w+#.-]*)[ \t]*$/;
/** An opening fence with its name right after the backticks, as in ```run: a line like "``` and so on" is not one. */
const NAMED = /^ {0,3}`+[\w.+#-]/;

/**
 * The names of the blocks the app acts on (each has a reader somewhere: chat.js, chatRuns.js, chatLater.js,
 * makeFiles.js); only these are repaired (COMMAND_BLOCKS only past a here-document, see heredocEnd), and the next one
 * of them bounds the repair (see repairedEnd).
 */
export const ACTION_BLOCKS = ['task', 'task-edit', 'task-remove', 'issue', 'project-issue', 'make-files', 'run', 'command', 'job', 'when-done', 'later', 'after'];

/**
 * The action blocks whose text is a command the app runs once the person approves it (chatRuns.js, chatLater.js): their
 * end is only ever moved past a here-document's body (see heredocEnd), never by counting fences (see repairedEnd).
 */
export const COMMAND_BLOCKS = ['run', 'command', 'job', 'when-done', 'later', 'after'];

/** Up to `indent` spaces taken off the front of a line inside a block, as Markdown does. */
const unindent = (line, indent) => (indent ? line.replace(new RegExp(`^ {0,${indent}}`), '') : line);

/** The first word after an opening fence's backticks, lowercased ('' for none), and the rest of that line. */
function nameOf(rest) {
  const [, name = '', info = ''] = /^(\S*)\s*(.*)$/.exec(rest.trim()) ?? [];
  return { name: name.toLowerCase(), info };
}

/**
 * Where an action block that seemed to end at line `end` really ends (see the repair above): the last bare fence line
 * after it, up to the next action block, when there is an even number of them (more than none); else `end` itself.
 */
function repairedEnd(lines, end, fence, actions) {
  const bare = [];
  const named = []; // fences of named blocks open in these lines
  for (let j = end + 1; j < lines.length; j++) {
    const line = lines[j].replace(/\r$/, '');
    const close = CLOSE.exec(line);
    if (close) {
      if (named.length) {
        if (close[1].length >= named.at(-1)) named.pop();
      } else if (close[1].length >= fence) bare.push(j);
      continue;
    }
    const open = OPEN.exec(line);
    if (!open || !NAMED.test(line)) continue;
    if (actions.has(nameOf(open[3]).name)) break;
    named.push(open[2].length);
  }
  return bare.length && bare.length % 2 === 0 ? bare.at(-1) : end;
}

/**
 * The here-documents a shell line opens (`<<EOF`, `<<-'EOF'`, `<< "END"`; not a `<<<` here-string), as [{ end, dash }]
 * in order: `end` the word that ends its body, `dash` true for `<<-` (tabs before that word allowed). Quoted text and
 * comments are skipped, so `echo "<<EOF"` opens none.
 */
export function heredocsOpened(line) {
  const s = String(line ?? '');
  const found = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') i++;
    else if (c === "'") {
      const close = s.indexOf("'", i + 1);
      i = close < 0 ? s.length : close;
    } else if (c === '"') {
      let j = i + 1;
      while (j < s.length && s[j] !== '"') j += s[j] === '\\' ? 2 : 1;
      i = j;
    } else if (c === '#' && (i === 0 || /[\s;&|(]/.test(s[i - 1]))) break;
    else if (c === '<' && s[i + 1] === '<') {
      if (s[i + 2] === '<') {
        i += 2; // (a here-string: no body on the next lines)
        continue;
      }
      const m = /^<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([A-Za-z_][\w.-]*))/.exec(s.slice(i));
      if (!m) continue;
      found.push({ end: m[2] ?? m[3] ?? m[4], dash: !!m[1] });
      i += m[0].length - 1;
    }
  }
  return found;
}

/**
 * Where a command block (opened at line `start`, its fence `fence` backticks long, indented `indent` spaces) that
 * seemed to end at line `end` really ends: when `end` lies inside the body of a here-document opened in the block,
 * the first closing fence after that body (and any later one's) ends; a fence line inside a body is only text. Else,
 * and when the body never ends, or no closing fence follows it before the next action block, `end` itself.
 */
function heredocEnd(lines, start, end, fence, indent, actions) {
  const waiting = []; // the here-documents whose bodies come next, the first one being read
  for (let j = start + 1; j < lines.length; j++) {
    const line = unindent(lines[j].replace(/\r$/, ''), indent);
    if (waiting.length) {
      const h = waiting[0];
      if ((h.dash ? line.replace(/^\t+/, '') : line) === h.end) waiting.shift();
      continue;
    }
    if (j >= end) {
      const close = CLOSE.exec(line);
      if (close && close[1].length >= fence) return j;
      const open = OPEN.exec(line);
      if (j > end && open && NAMED.test(line) && actions.has(nameOf(open[3]).name)) return end;
    }
    waiting.push(...heredocsOpened(line));
  }
  return end;
}

/** How many lines after a block's end its stray closing fence may be, to count as the same mix-up. */
const CUT_SHORT_REACH = 80;

/**
 * Whether an action block that closed at line `end` with a fence LONGER than its own (`fence` backticks) probably ended
 * early: Claude wrote a longer fence inside it (````), which looks like the block's end. The signs, in the lines after
 * it (up to the next action block, and no further than CUT_SHORT_REACH lines): more fence lines follow, and the last
 * of them is a bare fence of the block's own length that closes nothing (it can't close what is open, or opens
 * something that never ends), as the block's real closing line would. Returns the index of that line, or -1.
 * Ordinary replies don't look like this: their later code blocks pair up, the last fence closing one.
 */
export function strayFenceAfter(lines, end, fence, actions = new Set(ACTION_BLOCKS)) {
  const first = CLOSE.exec(String(lines[end] ?? '').replace(/\r$/, ''));
  if (!first || first[1].length <= fence) return -1;
  const open = []; // fences of the code blocks open in the lines after
  let last = null; // the last fence line: { at, length, bare, closed }
  for (let j = end + 1; j < lines.length && j <= end + CUT_SHORT_REACH; j++) {
    const line = lines[j].replace(/\r$/, '');
    const close = CLOSE.exec(line);
    if (close) {
      const length = close[1].length;
      if (open.length && length >= open.at(-1)) {
        open.pop();
        last = { at: j, length, closed: true };
      } else {
        // (Inside a longer block it is only text; with nothing open it opens a block, which may never end.)
        if (!open.length) open.push(length);
        last = { at: j, length, closed: false };
      }
      continue;
    }
    const opener = OPEN.exec(line);
    if (!opener || !NAMED.test(line) || open.length) continue;
    if (actions.has(nameOf(opener[3]).name)) break;
    open.push(opener[2].length);
    last = { at: j, length: opener[2].length, closed: false, named: true };
  }
  return last && !last.closed && !last.named && last.length === fence ? last.at : -1;
}

/**
 * The reply cut into its pieces, in order: plain lines (strings) and blocks ({ name: the first word after the fence,
 * lowercased, '' for none; info: the rest of that line; body: the text inside; raw: the block as written; repaired:
 * true when its end was moved, see above; cutShort: the text after it up to the stray fence, when it probably ended
 * early at a longer fence inside it, see strayFenceAfter; unclosed: true for a command block the reply ended inside). `actions`: more names of action blocks, besides ACTION_BLOCKS.
 */
export function splitReply(reply, actions = []) {
  const acts = new Set([...ACTION_BLOCKS, ...[...actions].map((a) => String(a).toLowerCase())]);
  const lines = String(reply ?? '').split('\n');
  const pieces = [];
  for (let i = 0; i < lines.length; i++) {
    // (A ~~~ code block, as Markdown also has, is only ever an ordinary one: everything in it is text.)
    const tilde = TILDE_OPEN.exec(lines[i].replace(/\r$/, ''));
    if (tilde) {
      const close = new RegExp(`^ {0,3}~{${tilde[2].length},}[ \\t]*$`);
      let end = i + 1;
      while (end < lines.length && !close.test(lines[end].replace(/\r$/, ''))) end++;
      const body = lines.slice(i + 1, end).map((l) => unindent(l.replace(/\r$/, ''), tilde[1].length));
      pieces.push({ name: '', info: tilde[3].trim(), body: body.join('\n'), raw: lines.slice(i, end + 1).join('\n') });
      i = end;
      continue;
    }
    const open = OPEN.exec(lines[i].replace(/\r$/, ''));
    if (!open) {
      pieces.push(lines[i]);
      continue;
    }
    const [, indent, fence, rest] = open;
    const { name, info } = nameOf(rest);
    const inner = []; // fences of named blocks quoted inside this one, still open
    let end = lines.length; // the closing line, or past the end when it is never closed
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j].replace(/\r$/, '');
      const close = CLOSE.exec(line);
      if (close) {
        if (inner.length && close[1].length >= inner.at(-1)) inner.pop();
        else if (close[1].length >= fence.length) {
          end = j;
          break;
        }
        continue;
      }
      const quoted = OPEN.exec(line);
      if (quoted && NAMED.test(line)) inner.push(quoted[2].length);
    }
    const closed = end < lines.length;
    const action = closed && name && acts.has(name);
    // (A longer fence inside the block that ended it early: the block stays cut where it ended, with the rest shown.)
    const stray = action ? strayFenceAfter(lines, end, fence.length, acts) : -1;
    // (A command block's end only moves past a here-document's body, never by counting the fences after it.)
    const real = !action || stray >= 0 ? end
      : COMMAND_BLOCKS.includes(name) ? heredocEnd(lines, i, end, fence.length, indent.length, acts)
      : repairedEnd(lines, end, fence.length, acts);
    const body = lines.slice(i + 1, Math.min(real, lines.length)).map((l) => unindent(l.replace(/\r$/, ''), indent.length));
    pieces.push({ name, info, body: body.join('\n'), raw: lines.slice(i, real + 1).join('\n'), ...(real !== end ? { repaired: true } : {}),
      ...(stray >= 0 ? { cutShort: lines.slice(end + 1, stray + 1).join('\n').replace(/\r/g, '') } : {}),
      // (A command block the reply ends inside never closed: the command may be cut off, so its card says so.)
      ...(!closed && COMMAND_BLOCKS.includes(name) ? { unclosed: true } : {}) });
    i = real;
  }
  return pieces;
}

/** A reply with blocks taken out, tidied: no more than one empty line in a row, nothing around it. */
const tidy = (text) => text.replace(/\n{3,}/g, '\n\n').trim();

/**
 * Take the blocks the app acts on out of a reply, in one pass. `takers` maps a block name to a function that reads
 * such a block ({ name, info, body, raw }) and returns what it asks for, or null when it isn't usable (it then stays
 * in the reply for the person to see). Blocks with other names, and blocks inside other blocks, stay as they are.
 * The blocks named in `takers` count as action blocks too, whose uneven fences are repaired (see splitReply).
 * Returns { text: the reply without the taken blocks, found: [{ name, value, repaired? }] in the order they were
 * written }, `repaired` being true for a block whose end was moved, and `unreadable`: [{ name, raw }] for the blocks
 * with a name in `takers` that its reader couldn't use (they stay in the reply as written; the app can say so).
 */
export function takeBlocks(reply, takers) {
  const found = [];
  const unreadable = [];
  const kept = splitReply(reply, Object.keys(takers)).map((piece) => {
    if (typeof piece === 'string') return piece;
    const take = piece.name && Object.hasOwn(takers, piece.name) ? takers[piece.name] : null;
    const value = take ? take(piece) : null;
    if (value == null) {
      if (take) unreadable.push({ name: piece.name, raw: piece.raw, ...(piece.cutShort ? { cutShort: piece.cutShort } : {}), ...(piece.unclosed ? { unclosed: true } : {}) });
      return piece.raw;
    }
    found.push({ name: piece.name, value, ...(piece.repaired ? { repaired: true } : {}), ...(piece.cutShort ? { cutShort: piece.cutShort } : {}), ...(piece.unclosed ? { unclosed: true } : {}) });
    return '';
  });
  return { text: tidy(kept.join('\n')), found, unreadable };
}

/**
 * What Claude is told about code blocks inside the blocks the app acts on: four backticks around a block holding any
 * code block, and a language on every code block, so a bare ``` never ends a block early (issue #37).
 */
export const QUOTE_BLOCK_NOTE = [
  'Start every block like these on a line of its own and end it with a line holding only the closing backticks.',
  'If a block\'s text contains any code block at all (a traceback, a command, a config snippet, or another block like',
  'these, for example a task whose description includes a run block), open and close the outer block with four',
  'backticks (````task … ````, ````issue … ````), and always give each code block inside it a language (```text,',
  '```python, ```bash) rather than a bare ``` fence; a bare ``` line inside a block opened with three backticks ends',
  'that block early. Give the code blocks in the rest of your reply a language too. A block inside another is never',
  'acted on by itself. The outer fence must be longer than every fence inside it: if the text inside holds a line of',
  'four backticks, open and close the block with five; a block closed by a longer fence than it opened with ends',
  'there, and the rest is cut off.',
].join(' ');
