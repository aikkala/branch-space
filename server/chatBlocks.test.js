// Run with: npm test
// The blocks in Claude's chat reply are found in one pass, shared by every kind, so a block mentioned or quoted
// inside another one is never taken for a block of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitReply, takeBlocks } from './chatBlocks.js';
import { Chats, takeIssues, takeProjectIssues, takeTaskEdits, takeTasks } from './chat.js';
import { takeRuns } from './chatRuns.js';
import { takeLaters } from './chatLater.js';

const F = '```';

/** Chats.replyParts with every block kind turned on, the messages for them stood in for by plain objects. */
async function parts(reply) {
  const fake = {
    editTask: () => {},
    addTask: () => {},
    taskModels: () => null,
    taskEditMessage: (branch, e) => ({ role: 'task-edit', ...e }),
    taskMessage: async (branch, t) => ({ role: 'task', ...t }),
    runMessage: (branch, command, turn, { name, job, type }) => ({ role: 'run', command, name, ...(job ? { job } : {}), type }),
    jobActionMessage: (branch, a) => ({ role: 'job-action', action: a.action, want: a.want }),
    laterMessage: async (branch, later) => ({ role: 'later', ...later }),
    projectIssueMessage: (branch, it) => ({ role: 'project-issue', ...it }),
  };
  return Chats.prototype.replyParts.call(fake, 'main', reply, { github: {} });
}

// The real failure: a task-edit whose description mentions a run block in the middle of a sentence.
const INLINE = [
  'I changed the task.',
  '',
  `${F}task-edit`,
  'Task: 7',
  'Title: Note where commands run',
  `When Claude suggests a command that opens a window, it writes ${F}run type="desktop"${F} in the middle of its`,
  'reply. Show a note on that command\'s card saying it uses the screen, and keep the rest of the card as it is.',
  F,
  '',
  'Anything else?',
].join('\n');

test('a run block mentioned mid-sentence inside a task-edit stays part of the task text (the real failure)', async () => {
  const { text, edits } = takeTaskEdits(INLINE);
  assert.equal(edits.length, 1);
  assert.equal(edits[0].id, '7');
  assert.match(edits[0].prompt, /it writes ```run type="desktop"``` in the middle of its\nreply\. Show a note/);
  assert.match(edits[0].prompt, /keep the rest of the card as it is\.$/);
  assert.equal(text, 'I changed the task.\n\nAnything else?');
  // Nothing is offered as a command to run, and nothing of the task is left in the reply.
  assert.deepEqual(takeRuns(INLINE).commands, []);
  const all = await parts(INLINE);
  assert.equal(all.replyText, 'I changed the task.\n\nAnything else?');
  assert.deepEqual(all.commands, []);
  assert.deepEqual(all.added.map((m) => m.role), ['task-edit']);
  assert.match(all.added[0].prompt, /keep the rest of the card as it is\.$/);
});

test('a whole run block quoted inside a four-backtick task-edit is its text, not a command', async () => {
  const reply = [
    'Done.',
    '````task-edit',
    'Task: 3',
    'Make the chat show this as a command card:',
    '',
    `${F}run type="desktop"`,
    'npm run demo',
    F,
    '',
    'and keep it after a reload.',
    '````',
    'Shall I start it?',
  ].join('\n');
  const all = await parts(reply);
  assert.deepEqual(all.commands, []);
  assert.deepEqual(all.added.map((m) => m.role), ['task-edit']);
  assert.equal(all.added[0].prompt, `Make the chat show this as a command card:\n\n${F}run type="desktop"\nnpm run demo\n${F}\n\nand keep it after a reload.`);
  assert.equal(all.replyText, 'Done.\n\nShall I start it?');
});

test('a run block quoted with the same three backticks inside a task stays inside it too', async () => {
  const reply = [
    `${F}task`,
    'Title: Demo command',
    'Add a script so this works:',
    `${F}run`,
    'npm run demo',
    F,
    'Then mention it in the README.',
    F,
    'Added it.',
  ].join('\n');
  const all = await parts(reply);
  assert.deepEqual(all.commands, []);
  assert.deepEqual(all.added.map((m) => m.role), ['task']);
  assert.equal(all.added[0].prompt, `Add a script so this works:\n${F}run\nnpm run demo\n${F}\nThen mention it in the README.`);
  assert.equal(all.replyText, 'Added it.');
});

test('blocks inside issues, project issues and when-done blocks are not acted on either', async () => {
  const reply = [
    '````issue',
    'Title: Quoted blocks',
    'Claude wrote:',
    `${F}task`,
    'Title: Inner',
    'Not a real task',
    F,
    '````',
    '````project-issue',
    'Title: Docs',
    `${F}when-done`,
    'wait: everything',
    'run: shutdown now',
    F,
    '````',
  ].join('\n');
  const all = await parts(reply);
  assert.deepEqual(all.added.map((m) => m.role), ['issue', 'project-issue']);
  assert.match(all.added[0].body, /```task\nTitle: Inner\nNot a real task\n```/);
  assert.match(all.added[1].body, /run: shutdown now/);
  assert.equal(all.replyText, '');
});

test('backticks in the middle of a line never open or close a block', () => {
  const reply = `Write ${F}run npm test${F} to ask.\nOr this: ${F}task\nTitle: no\nNot a task`;
  assert.deepEqual(takeRuns(reply).commands, []);
  assert.deepEqual(takeTasks(reply).tasks, []);
  assert.equal(takeTasks(reply).text, reply);
  // A line starting with a fence that has more backticks later on is inline code, not a block.
  assert.deepEqual(takeRuns(`${F}run type="desktop"${F} is how it looks.\nnpm test\n${F}`).commands, []);
  // A line with text after the closing backticks doesn't close the block.
  const { tasks } = takeTasks(`${F}task\nTitle: T\nUse ${F} here\n${F} and more\nstill the task\n${F}\nafter`);
  assert.equal(tasks[0].prompt, `Use ${F} here\n${F} and more\nstill the task`);
});

test('a block closes only with at least as many backticks as opened it, and may be indented', () => {
  const { runs, text } = takeRuns(`Try:\n  ${F}run console="tests"\n  npm test\n  ${F}\nok`);
  // (A command always runs on its card: an older "console" word only names it.)
  assert.deepEqual(runs, [{ command: 'npm test', name: 'tests', type: null }]);
  assert.equal(text, 'Try:\n\nok');
  const long = takeTasks(`\`\`\`\`\`task\nTitle: T\nbody\n\`\`\`\`\nmore body\n\`\`\`\`\`\nafter`);
  assert.equal(long.tasks[0].prompt, 'body\n````\nmore body');
  assert.equal(long.text, 'after');
  // Four spaces in front is not a fence any more.
  assert.deepEqual(takeRuns(`    ${F}run\n    npm test\n    ${F}`).commands, []);
});

test('an unclosed block at the end of the reply still counts, closing at the end', () => {
  assert.deepEqual(takeRuns(`Running it:\n${F}run\nnpm test`).commands, ['npm test']);
  assert.deepEqual(takeTasks(`${F}task\nTitle: T\nDo it`).tasks, [{ title: 'T', prompt: 'Do it' }]);
  assert.equal(takeTasks(`${F}task\nTitle: T\nDo it`).text, '');
});

test('ordinary code blocks stay in the reply, and blocks inside them are left alone', async () => {
  const reply = [
    'Here is the function:',
    `${F}js`,
    'const x = 1;',
    F,
    'And how a run block looks:',
    `${F}markdown`,
    `${F}run`,
    'npm test',
    F,
    F,
    'Plain one:',
    F,
    'just text',
    F,
  ].join('\n');
  const all = await parts(reply);
  assert.deepEqual(all.commands, []);
  assert.deepEqual(all.added, []);
  assert.equal(all.replyText, reply);
});

test('several blocks of different kinds in one reply are all found, in order, as before', async () => {
  const reply = [
    'Let me run the tests:',
    `${F}run console="tests"`,
    '$ npm test',
    F,
    'And when that is done:',
    `${F}when-done`,
    'wait: command',
    'run: notify-send done',
    F,
    `${F}task`,
    'Title: Dark mode',
    'Add a dark mode.',
    F,
    `${F}task-edit`,
    'Task: 2',
    'Title: Renamed',
    F,
    `${F}issue`,
    'Title: Bug',
    'It broke.',
    F,
    `${F}project-issue`,
    'Title: Docs',
    'Project: other',
    'Write docs.',
    F,
    'That is all.',
  ].join('\n');
  const all = await parts(reply);
  assert.deepEqual(all.commands, ['npm test']);
  assert.deepEqual(all.added.map((m) => m.role), ['task-edit', 'task', 'run', 'later', 'issue', 'project-issue']);
  assert.deepEqual(all.added.find((m) => m.role === 'run'), { role: 'run', command: 'npm test', name: 'tests', type: null });
  assert.deepEqual(all.added.find((m) => m.role === 'later'), { role: 'later', command: 'notify-send done', wait: 'command', onlyIfOk: false });
  assert.deepEqual(all.added.find((m) => m.role === 'task-edit'), { role: 'task-edit', id: '2', title: 'Renamed', prompt: '' });
  assert.equal(all.added.find((m) => m.role === 'project-issue').project, 'other');
  assert.equal(all.replyText, 'Let me run the tests:\n\nAnd when that is done:\n\nThat is all.');
  // Each kind's own reader still finds the same on its own.
  assert.deepEqual(takeLaters(reply).laters.length, 1);
  assert.deepEqual(takeTasks(reply).tasks, [{ title: 'Dark mode', prompt: 'Add a dark mode.' }]);
  assert.equal(takeIssues(reply).issues[0].title, 'Bug');
  assert.equal(takeProjectIssues(reply).issues[0].body, 'Write docs.');
});

test('a block a reader cannot use stays in the reply as written', () => {
  const reply = `${F}task-edit\nno number here\n${F}\nok`;
  assert.deepEqual(takeTaskEdits(reply).edits, []);
  assert.equal(takeTaskEdits(reply).text, reply);
  // A task-edit block is never taken for a new task, whatever runs first.
  assert.deepEqual(takeTasks(`${F}task-edit\nTask: 1\nnew text\n${F}`).tasks, []);
});

test('the reply is split into lines and blocks with their names and details', () => {
  const pieces = splitReply(`hi\n${F}Run console="a b"\nls\n${F}\nbye`);
  assert.deepEqual(pieces, ['hi', { name: 'run', info: 'console="a b"', body: 'ls', raw: `${F}Run console="a b"\nls\n${F}` }, 'bye']);
  const { text, found } = takeBlocks(`a\n${F}x\n1\n${F}\n${F}y\n2\n${F}`, { x: (b) => b.body });
  assert.deepEqual(found, [{ name: 'x', value: '1' }]);
  assert.equal(text, `a\n\n${F}y\n2\n${F}`);
});

test('a job block with a command is a job to run; one whose first line says stop, close, remove or unqueue asks about one', async () => {
  const reply = [
    'This is heavy, so as a job:',
    `${F}job name="train-1" type="container"`,
    'python train.py --epochs 50',
    F,
    'And the old one can stop:',
    `${F}job stop`,
    'Job 3',
    F,
    'A quick check:',
    `${F}run`,
    'npm test',
    F,
  ].join('\n');
  const all = await parts(reply);
  assert.deepEqual(all.commands, ['python train.py --epochs 50', 'npm test']);
  assert.deepEqual(all.added.filter((m) => m.role === 'run'), [
    { role: 'run', command: 'python train.py --epochs 50', name: 'train-1', job: true, type: 'container' },
    { role: 'run', command: 'npm test', name: null, type: null },
  ]);
  assert.deepEqual(all.added.filter((m) => m.role === 'job-action'), [{ role: 'job-action', action: 'stop', want: 'Job 3' }]);
  assert.equal(all.replyText, 'This is heavy, so as a job:\n\nAnd the old one can stop:\n\nA quick check:');
  // takeRuns finds the job's command and leaves the request to stop one alone.
  const { runs, text } = takeRuns(reply);
  assert.deepEqual(runs.map((r) => [r.command, !!r.job]), [['python train.py --epochs 50', true], ['npm test', false]]);
  assert.match(text, /```job stop\nJob 3\n```/);
});
