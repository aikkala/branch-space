import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CANONICAL, LineModel, MarkReader, TerminalShell, escapeMark, plainText, shellLaunch, unescapeMark } from './shell.js';
import { ptyPython } from './pty.js';

// The shell integration of a console's real terminal (see shell.js): the markers the shell prints, read back.

const mark = (nonce, body) => `\x1b]6973;${nonce};${body}\x07`;

test('the shell\'s markers are read out of what the terminal shows, also when cut in two', () => {
  const r = new MarkReader('abc');
  const text = `hi${mark('abc', 'A')}$ ${mark('abc', 'B')}ls${mark('abc', 'E;ls -l\\x3b pwd')}${mark('abc', 'C')}out\r\n${mark('abc', 'D;2')}${mark('abc', 'P;Cwd=/tmp/x')}`;
  const cut = text.indexOf('6973;abc;C') - 1;
  const pieces = [...r.feed(text.slice(0, cut)), ...r.feed(text.slice(cut))];
  assert.deepEqual(pieces.filter((p) => typeof p !== 'string'), [
    { kind: 'A' }, { kind: 'B' }, { kind: 'E', text: 'ls -l; pwd' }, { kind: 'C' }, { kind: 'D', code: 2 }, { kind: 'P', cwd: '/tmp/x' },
  ]);
  assert.equal(pieces.filter((p) => typeof p === 'string').join(''), 'hi$ lsout\r\n');
});

test('look-alike markers from a program (without the terminal\'s secret, or OSC 133/633) are taken out, not believed', () => {
  const r = new MarkReader('abc');
  const pieces = r.feed(`a${mark('wrong', 'D;0')}b\x1b]133;D;0\x07c\x1b]633;E;x\x07d\x1b]0;title\x07e`);
  assert.deepEqual(pieces.filter((p) => typeof p !== 'string'), []);
  assert.equal(pieces.join(''), 'abcd\x1b]0;title\x07e');
});

test('a command line survives the trip through a marker', () => {
  const line = 'echo "a;b" \\ \n\x1b[31m';
  assert.equal(unescapeMark(escapeMark(line)), line);
  assert.doesNotMatch(escapeMark(line), /[;\n\x1b]/);
  assert.match(CANONICAL.command('a;b'), /^\x1b\]633;E;a\\x3bb\x07$/);
});

test('what the person types at the prompt tells whether they have started a command line', () => {
  const l = new LineModel();
  assert.equal(l.started, false);
  l.feed('ech');
  assert.equal(l.started, true);
  l.feed('\x7f\x7f\x7f');
  assert.equal(l.started, false);
  l.feed('\x1b[200~pasted\x1b[201~');
  assert.equal(l.text, 'pasted');
  l.feed('\x15');
  assert.equal(l.started, false);
  l.feed('\x1b[A'); // (history: what it brings back isn't known, so it counts as started)
  assert.equal(l.started, true);
  l.feed('\r');
  assert.equal(l.started, false);
  assert.equal(l.entered, true);
});

test('a command\'s output as plain text for Claude: colours out, progress bars as they ended, full-screen programs left out', () => {
  assert.equal(plainText('\x1b[31mred\x1b[0m\r\n10%\r50%\r100%\r\n'), 'red\n100%\n');
  assert.equal(plainText('before\r\n\x1b[?1049h\x1b[2J\x1b[Hvim screen\x1b[?1049lafter'), 'before\n\n(a full-screen program ran here)\nafter');
  assert.equal(plainText('a\x1b]8;;http://x\x07link\x1b]8;;\x07'), 'alink');
});

test('bash and zsh are started with the integration; another shell is swapped for bash', () => {
  const bash = shellLaunch({ HOME: '/h' }, { nonce: 'n', shell: '/bin/bash', dir: '/i' });
  assert.deepEqual(bash.argv, ['/bin/bash', '--rcfile', '/i/bashrc', '-i']);
  assert.equal(bash.env.BRANCH_SPACE_SHELL_NONCE, 'n');
  const zsh = shellLaunch({ HOME: '/h' }, { nonce: 'n', shell: '/usr/bin/zsh', dir: '/i' });
  assert.equal(zsh.env.ZDOTDIR, '/i/zsh');
  assert.equal(zsh.env.BRANCH_SPACE_USER_ZDOTDIR, '/h');
  if (fs.existsSync('/bin/bash')) assert.equal(shellLaunch({}, { nonce: 'n', shell: '/usr/bin/fish', dir: '/i' }).argv[0], '/bin/bash');
});

test('a real bash with the integration: prompts, commands, exit codes and the folder are followed', { skip: ptyPython() && fs.existsSync('/bin/bash') ? false : 'needs Python 3 and bash' }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bs-shell-')));
  const events = [];
  const s = new TerminalShell({
    cwd: dir, env: { PATH: process.env.PATH, HOME: dir, SHELL: '/bin/bash' },
    hooks: {
      started: (x) => { events.push(['started', x.who, x.command]); return x.id ?? 'own'; },
      ended: (id, x) => { events.push(['ended', id, x.code]); return ''; },
      cwd: (f) => events.push(['cwd', f]),
    },
  });
  try {
    await s.ready();
    assert.equal(s.free, true);
    assert.equal(s.type('false', 'r1'), true);
    assert.equal(s.free, false);
    const wait = async (check) => {
      for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
      assert.ok(check());
    };
    await wait(() => s.free);
    s.write('mkdir -p sub && cd sub\r');
    await wait(() => events.some((e) => e[0] === 'cwd'));
    assert.deepEqual(events, [['started', 'claude', 'false'], ['ended', 'r1', 1], ['started', 'you', 'mkdir -p sub && cd sub'], ['ended', 'own', 0], ['cwd', path.join(dir, 'sub')]]);
    // The person types half a line: Claude's command isn't typed over it.
    await wait(() => s.free);
    s.write('echo half');
    assert.equal(s.typing, true);
    assert.equal(s.type('echo claude', 'r2'), false);
    // (The page gets plain markers, never the shell's secret.)
    assert.doesNotMatch(s.replay, new RegExp(s.nonce));
  } finally {
    s.end();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
