// The blocks in Claude's chat reply that the app acts on (```task, ```task-edit, ```issue, ```project-issue, ```run,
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
// Ordinary code blocks (```js, or no name) are found too, so blocks inside them are left alone, and stay in the reply.

const OPEN = /^( {0,3})(`{3,})[ \t]*([^`]*)$/;
const CLOSE = /^ {0,3}(`{3,})[ \t]*$/;

/** Up to `indent` spaces taken off the front of a line inside a block, as Markdown does. */
const unindent = (line, indent) => (indent ? line.replace(new RegExp(`^ {0,${indent}}`), '') : line);

/**
 * The reply cut into its pieces, in order: plain lines (strings) and blocks ({ name: the first word after the fence,
 * lowercased, '' for none; info: the rest of that line; body: the text inside; raw: the block as written }).
 */
export function splitReply(reply) {
  const lines = String(reply ?? '').split('\n');
  const pieces = [];
  for (let i = 0; i < lines.length; i++) {
    const open = OPEN.exec(lines[i].replace(/\r$/, ''));
    if (!open) {
      pieces.push(lines[i]);
      continue;
    }
    const [, indent, fence, rest] = open;
    const [, name = '', info = ''] = /^(\S*)\s*(.*)$/.exec(rest.trim()) ?? [];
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
      // (A quoted block has its name right after the backticks, as in ```run: a line like "``` and so on" is not one.)
      if (quoted && /^ {0,3}`+[\w.+#-]/.test(line)) inner.push(quoted[2].length);
    }
    const body = lines.slice(i + 1, Math.min(end, lines.length)).map((l) => unindent(l.replace(/\r$/, ''), indent.length));
    pieces.push({ name: name.toLowerCase(), info, body: body.join('\n'), raw: lines.slice(i, end + 1).join('\n') });
    i = end;
  }
  return pieces;
}

/** A reply with blocks taken out, tidied: no more than one empty line in a row, nothing around it. */
const tidy = (text) => text.replace(/\n{3,}/g, '\n\n').trim();

/**
 * Take the blocks the app acts on out of a reply, in one pass. `takers` maps a block name to a function that reads
 * such a block ({ name, info, body, raw }) and returns what it asks for, or null when it isn't usable (it then stays
 * in the reply for the person to see). Blocks with other names, and blocks inside other blocks, stay as they are.
 * Returns { text: the reply without the taken blocks, found: [{ name, value }] in the order they were written }.
 */
export function takeBlocks(reply, takers) {
  const found = [];
  const kept = splitReply(reply).map((piece) => {
    if (typeof piece === 'string') return piece;
    const take = piece.name && Object.hasOwn(takers, piece.name) ? takers[piece.name] : null;
    const value = take ? take(piece) : null;
    if (value == null) return piece.raw;
    found.push({ name: piece.name, value });
    return '';
  });
  return { text: tidy(kept.join('\n')), found };
}

/** What Claude is told about quoting one block inside another. */
export const QUOTE_BLOCK_NOTE = [
  'Start every block like these on a line of its own and end it with a line holding only the closing backticks.',
  'If a block needs to show another block inside it (for example a task whose description includes a run block),',
  'open and close the outer block with four backticks (````task … ````); a block inside another is never acted on',
  'by itself.',
].join(' ');
