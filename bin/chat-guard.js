#!/usr/bin/env node
// The PreToolUse hook Branch Space gives a chat's Claude: turns down reads outside the project's folders and WebFetch
// calls to sites not allowed in Settings → What chat Claude may open (see server/chatGuard.js).
import { runChatGuard } from '../server/chatGuard.js';

runChatGuard().then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    // (A guard that fails turns the call down: it is there to keep things out.)
    process.stderr.write(`Branch Space blocked this: its check failed (${err?.message ?? err}).\n`);
    process.exitCode = 2;
  },
);
