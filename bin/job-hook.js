#!/usr/bin/env node
// The PreToolUse hook Branch Space gives a job's Claude: turns down Bash commands that detach a process or wait for one
// in a loop, telling Claude to hand long commands over instead (see server/jobHook.js).
import { runHook } from '../server/jobHook.js';

runHook().then(
  (code) => {
    process.exitCode = code;
  },
  () => {
    process.exitCode = 0; // (a hook that fails lets the command through)
  },
);
