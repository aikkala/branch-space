import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ReplayGate, Transcript, colourCode, countLines, endWords, findUrls, linkTarget, paint, summaryLine } from '../web/src/termBlocks.js';
import { CANONICAL } from './shell.js';

// What a console's real terminal shows, as the page gets it (see server/shell.js): the shell's prompts and command
// lines, with Branch Space's own markers around each command.
const prompt = `${CANONICAL.prompt}\x1b[1;32mdemo\x1b[0m$ ${CANONICAL.input}`;
const ran = (who, id, command, output, code) => `${who === 'claude' ? CANONICAL.claude : ''}${command}\r\n${CANONICAL.command(command)}${CANONICAL.start(who, id)}${output}${CANONICAL.end(code)}`;
const colours = { claude: '#c4a5ff', you: '#2dd4bf' };
const CLAUDE = colourCode(colours.claude);
const YOU = colourCode(colours.you);

const session = [
  prompt, ran('claude', 'r1', 'npm test', '\x1b[31mFAIL\x1b[0m one test\r\n', 1),
  prompt, ran('you', 'o1', 'seq 1 3', '1\r\n2\r\n3\r\n', 0),
  prompt, ran('you', 'o2', 'vim notes.txt', '\x1b[?1049h\x1b[Hfull screen\x1b[?1049l', 0),
  prompt,
].join('');

test('the stream is read into command blocks: who ran each, its command, how it ended and how many lines it printed', () => {
  const t = new Transcript({ colours });
  t.push(session);
  assert.deepEqual(t.blocks.map((b) => [b.key, b.who, b.command, b.code, b.lines, b.alt]), [
    ['r1', 'claude', 'npm test', 1, 1, false],
    ['o1', 'you', 'seq 1 3', 0, 3, false],
    ['o2', 'you', 'vim notes.txt', 0, 1, true],
  ]);
  assert.equal(t.current, null);
  assert.equal(t.text.slice(t.blocks[1].start, t.blocks[1].end), '1\r\n2\r\n3\r\n');
});

test('it comes in pieces as the terminal shows it, and a running command is the current block', () => {
  const t = new Transcript({ colours });
  const cut = session.indexOf('2\r\n3');
  const first = t.push(session.slice(0, cut));
  assert.equal(t.current?.key, 'o1');
  assert.deepEqual(first.ended.map((b) => b.key), ['r1']);
  const rest = t.push(session.slice(cut));
  assert.deepEqual(rest.ended.map((b) => b.key), ['o1', 'o2']);
  assert.equal(t.blocks[1].lines, 3);
});

test('command lines are coloured by who typed them, and output keeps its own colours', () => {
  const t = new Transcript({ colours });
  const { show } = t.push(session);
  // Claude's command line in Claude's colour (from its marker on), the person's in theirs, reset as each starts.
  assert.ok(show.includes(`${CANONICAL.claude}${CLAUDE}npm test`));
  assert.ok(show.includes(`${CANONICAL.input}${YOU}seq 1 3`));
  assert.ok(show.includes(`\x1b[0m${CANONICAL.start('claude', 'r1')}\x1b[31mFAIL\x1b[0m one test`));
  // (Only the command line: what is printed after the start isn't touched.)
  const out = show.slice(show.indexOf(CANONICAL.start('claude', 'r1')), show.indexOf(CANONICAL.end(1)));
  assert.ok(!out.includes(CLAUDE) && !out.includes(YOU));
});

test('a colour change the shell makes inside the command line keeps the line in its colour', () => {
  const state = { input: false, who: 'you' };
  const out = paint(`${CANONICAL.input}ls \x1b[0m-l`, state, { claude: CLAUDE, you: YOU });
  assert.equal(out, `${CANONICAL.input}${YOU}ls \x1b[0m${YOU}-l`);
  assert.equal(state.input, true);
});

test('folding swaps a block\'s output for one summary line, and the rest is written as it came', () => {
  const t = new Transcript({ colours });
  t.push(session);
  const open = t.render(new Set());
  const folded = t.render(new Set(['o1']));
  assert.ok(open.includes('1\r\n2\r\n3\r\n'));
  assert.ok(!folded.includes('1\r\n2\r\n3\r\n'));
  assert.ok(folded.includes('▸ seq 1 3 · done · 3 lines folded'));
  // Everything else is the same as unfolded (the prompt, the other blocks, the markers the page needs).
  assert.equal(folded.replace(/\x1b\[0m\x1b\[2m▸[^\r]*\x1b\[0m\r\n/, ''), open.replace('1\r\n2\r\n3\r\n', ''));
  // A full-screen program isn't folded.
  assert.ok(t.render(new Set(['o2'])).includes('full screen'));
  assert.equal(Transcript.foldable(t.blocks[2]), false);
});

test('long outputs start folded when the terminal is opened again', () => {
  const t = new Transcript({ colours });
  const lines = Array.from({ length: 250 }, (_v, i) => `line ${i}`).join('\r\n');
  t.push(`${prompt}${ran('you', 'big', 'cat big.log', `${lines}\r\n`, 0)}${prompt}${ran('you', 'small', 'ls', 'a\r\n', 0)}${prompt}`);
  assert.deepEqual([...t.longBlocks()], ['big']);
});

test('the oldest text goes past the limit, from a prompt on', () => {
  const t = new Transcript({ colours, max: 400 });
  for (let i = 0; i < 20; i++) t.push(`${prompt}${ran('you', `o${i}`, `echo ${i}`, `${i}\r\n`, 0)}`);
  assert.ok(t.text.length <= 400);
  assert.ok(t.text.startsWith(CANONICAL.prompt));
  assert.equal(t.blocks.at(-1).key, 'o19');
  for (const b of t.blocks) assert.equal(t.text.slice(b.start, b.end), `${b.key.slice(1)}\r\n`);
});

test('the summary line says how a command ended in plain words', () => {
  assert.equal(endWords({ code: 0 }), 'done');
  assert.equal(endWords({ code: 2 }), 'failed (exit 2)');
  assert.equal(endWords({ code: 130 }), 'stopped');
  assert.match(summaryLine({ command: 'x'.repeat(300), code: 0, lines: 1 }, { cols: 60 }), /x…/);
  assert.equal(countLines('a\r\nb'), 2);
  assert.equal(countLines('\rprogress 1\rprogress 2\r\n'), 1);
});

test('web addresses in the terminal and pages a command made are links', () => {
  assert.deepEqual(findUrls('Serving on http://127.0.0.1:8765/ (press Ctrl+C).'), [{ url: 'http://127.0.0.1:8765/', index: 11 }]);
  assert.deepEqual(findUrls('Local:   http://localhost:5173/,'), [{ url: 'http://localhost:5173/', index: 9 }]);
  assert.deepEqual(linkTarget('bs-file:r1/out/my%20plot.html'), { kind: 'file', run: 'r1', path: 'out/my plot.html' });
  assert.deepEqual(linkTarget('http://localhost:3000'), { kind: 'web', url: 'http://localhost:3000' });
  assert.equal(linkTarget('javascript:alert(1)'), null);
});

test('rebuilding the view (folding, reopening) never types the terminal\'s answers to old questions into the shell', async () => {
  const { default: xterm } = await import('@xterm/xterm');
  // A program that asked the terminal where its cursor is and what kind it is (as vim, htop and some prompts do).
  const asking = [prompt, ran('you', 'o1', 'vim notes.txt', '\x1b[?1049h\x1b[6n\x1b[c\x1b[Hfull screen\x1b[?1049l', 0), prompt].join('');
  const t = new Transcript({ colours });
  t.push(asking);
  const rebuild = (gate) => new Promise((done) => {
    const term = new xterm.Terminal({ cols: 80, rows: 24 });
    const toShell = [];
    term.onData((data) => {
      if (!gate || gate.pass(data)) toShell.push(data);
    });
    gate?.hold();
    term.write(t.render(new Set()), () => {
      gate?.release();
      done({ term, toShell });
    });
  });
  // Without the gate the terminal answers them again, and the answers would land on the shell's command line.
  const loose = await rebuild(null);
  assert.ok(loose.toShell.some((d) => d.startsWith('\x1b[')), 'the real terminal answers the old questions');
  loose.term.dispose();
  // With it, nothing reaches the shell; afterwards, what the person types (and new answers) go through again.
  const gate = new ReplayGate();
  const held = await rebuild(gate);
  assert.deepEqual(held.toShell, []);
  held.term.input('ls');
  assert.deepEqual(held.toShell, ['ls']);
  held.term.dispose();
});

test('while held, the gate refuses only the terminal\'s own answers; holds nest', () => {
  const gate = new ReplayGate();
  assert.equal(gate.pass('\x1b[1;1R'), true);
  gate.hold();
  gate.hold();
  assert.equal(gate.pass('\x1b[1;1R'), false);
  assert.equal(gate.pass('a'), true);
  gate.release();
  assert.equal(gate.pass('\x1b[?1;2c'), false);
  gate.release();
  gate.release();
  assert.equal(gate.pass('\x1b[?1;2c'), true);
});
