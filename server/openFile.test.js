// Run with: npm test
// "Open" and "Show in folder" for a file Claude made (server/openFile.js), on Linux, macOS and Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { isProgram, openCommands, openFile, showCommands, showInFolder } from './openFile.js';

/** Stands in for spawn: each command ends with the code `codes[cmd]` says, or isn't there. */
function pretend(codes, log = []) {
  return Object.assign((cmd, args, options) => {
    log.push({ cmd, args, options });
    const child = new EventEmitter();
    child.unref = () => {};
    queueMicrotask(() => (cmd in codes ? child.emit('exit', codes[cmd]) : child.emit('error', new Error('ENOENT'))));
    return child;
  }, { log });
}

test('each system opens a file with its own program, and shows it in its file manager', async () => {
  const mac = '/Users/ann/Q4 deck.pptx';
  assert.deepEqual(openCommands(mac, 'darwin'), [{ cmd: 'open', args: [mac] }]);
  assert.deepEqual(showCommands(mac, 'darwin'), [{ cmd: 'open', args: ['-R', mac] }]);

  const win = 'C:\\Users\\Ann\\Q4, deck & more.pptx';
  assert.deepEqual(openCommands(win, 'win32')[0].args, [`"${win}"`]);
  assert.deepEqual(showCommands(win, 'win32')[0].args, [`/select,"${win}"`]);
  assert.equal(showCommands(win, 'win32')[0].options.windowsVerbatimArguments, true, 'quoted as Explorer reads it');
  // (Explorer ends with 1 also when it worked.)
  await openFile(win, { platform: 'win32', spawnIt: pretend({ 'explorer.exe': 1 }) });

  const linux = '/home/ann/Run 1/Q4, deck.pptx';
  assert.equal(openCommands(linux, 'linux')[0].cmd, 'xdg-open');
  const spawnIt = pretend({ 'dbus-send': 0 });
  await showInFolder(linux, { platform: 'linux', spawnIt });
  assert.ok(spawnIt.log[0].args.includes('array:string:file:///home/ann/Run%201/Q4%2C%20deck.pptx'));
  assert.equal(spawnIt.log.length, 1);
});

test('without a file manager that selects files the folder opens, and when nothing works it says where the file is', async () => {
  const spawnIt = pretend({ 'xdg-open': 0, 'dbus-send': 1 });
  await showInFolder('/home/ann/Run 1/deck.pptx', { platform: 'linux', spawnIt });
  assert.deepEqual(spawnIt.log.map((c) => [c.cmd, c.args.at(-1)]), [['dbus-send', 'string:'], ['xdg-open', '/home/ann/Run 1']]);
  await assert.rejects(openFile('/home/ann/deck.pptx', { platform: 'linux', spawnIt: pretend({}) }), /The file is \/home\/ann\/deck\.pptx/);
});

test('a file that is a program is never opened (that would run it)', async () => {
  for (const f of ['/a/run.sh', 'C:\\a\\Setup.EXE', '/a/x.desktop', '/a/tool', '/a/x.command', 'C:\\a\\x.js']) assert.equal(isProgram(f), true, f);
  for (const f of ['/a/deck.pptx', '/a/report.pdf', '/a/chart.PNG', '/a/data.csv']) assert.equal(isProgram(f), false, f);
  const spawnIt = pretend({ 'xdg-open': 0 });
  await assert.rejects(openFile('/a/run.sh', { platform: 'linux', spawnIt }), /runs as a program/);
  assert.equal(spawnIt.log.length, 0);
});
