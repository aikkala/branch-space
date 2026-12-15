#!/usr/bin/env node
// Runs one command Claude asked to run, with the person's secret values hidden in what it prints (see
// server/hideOutput.js). Claude Code starts it through CLAUDE_CODE_SHELL_PREFIX; `--relay` is the copy that passes on
// what a program left running in the background still prints.
import { relay, runHidden } from '../server/hideOutput.js';

const args = process.argv.slice(2);
if (args[0] === '--relay') {
  relay().then(() => {});
} else {
  runHidden(args).then((code) => {
    process.exitCode = code;
  });
}
