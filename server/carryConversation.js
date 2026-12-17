// Carrying Claude's saved conversation over to another Claude account. Each account has its own Claude Code settings
// folder (CLAUDE_CONFIG_DIR, see accounts.js), and Claude Code keeps every conversation in that folder, at
// projects/<the working folder, every character other than a letter or digit made "-">/<session id>.jsonl (with,
// for some, a folder of the same name next to it holding what its tools saved). So `claude --resume <id>` on another
// account can't find a conversation another account had: before work stopped on one account carries on on another,
// the conversation is copied (never moved: the old account keeps its copy) to the same place in the new account's folder.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Claude Code's session ids are UUIDs; anything else (a path, say) is never looked up or copied. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/**
 * The settings folder Claude Code uses for `account` ({ id, dir }): its own folder, or for "Default" the one Claude
 * Code picks by itself (CLAUDE_CONFIG_DIR when Branch Space itself was started with it, else ~/.claude).
 */
export function claudeConfigDir(account, { env = process.env, home = os.homedir() } = {}) {
  return account?.dir || env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
}

/** The name of the folder Claude Code keeps the conversations started in `cwd` in: "/a/b.c_d" → "-a-b-c-d". */
export function conversationFolderName(cwd) {
  return path.resolve(cwd).replace(/[^a-zA-Z0-9]/g, '-');
}

/**
 * Where the account whose settings folder is `configDir` keeps the conversation `sessionId` started in `cwd`: the
 * folder named after `cwd` first, else any of its conversation folders (in case Claude Code names it differently,
 * such as a shortened name for a very long path). Null when it isn't there.
 */
export function findConversation(configDir, sessionId, cwd) {
  if (!SESSION_ID.test(String(sessionId ?? ''))) return null;
  const projects = path.join(configDir, 'projects');
  const file = `${sessionId}.jsonl`;
  const expected = path.join(projects, conversationFolderName(cwd), file);
  if (isFile(expected)) return expected;
  let folders = [];
  try {
    folders = fs.readdirSync(projects, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return null;
  }
  for (const name of folders) {
    const candidate = path.join(projects, name, file);
    if (isFile(candidate)) return candidate;
  }
  return null;
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * Before the conversation `sessionId` (started in `cwd`) is resumed on the account `to`, having last run on the
 * account `from` (both { id, name, dir }): copy it from `from`'s settings folder to the same place in `to`'s, so
 * `--resume` finds it there. `from`'s copy stays. Returns { same: true } when both are the same account (nothing to
 * do), { copied: true, file } when copied, or { copied: false, reason } (in plain words) when it couldn't be.
 */
export function carryConversation({ sessionId, cwd, from, to, env = process.env, home = os.homedir() }) {
  if (!from || !to) return { copied: false, reason: "it isn't known which Claude account the earlier work ran on" };
  const fromDir = claudeConfigDir(from, { env, home });
  const toDir = claudeConfigDir(to, { env, home });
  if ((from.id ?? 'default') === (to.id ?? 'default') || path.resolve(fromDir) === path.resolve(toDir)) return { same: true };
  if (!SESSION_ID.test(String(sessionId ?? ''))) return { copied: false, reason: 'the earlier conversation has no usable id' };
  const found = findConversation(fromDir, sessionId, cwd);
  if (!found) return { copied: false, reason: `its saved conversation isn't in ${from.name ?? 'the old account'}'s Claude folder (${fromDir}) any more` };
  const folder = path.join(toDir, 'projects', path.basename(path.dirname(found)));
  const file = path.join(folder, `${sessionId}.jsonl`);
  try {
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    fs.copyFileSync(found, file);
  } catch (err) {
    return { copied: false, reason: `copying it to ${to.name ?? 'the new account'}'s Claude folder failed (${err.message})` };
  }
  // What the conversation's tools saved next to it (long outputs it refers to): nice to have, not needed to resume.
  const extras = path.join(path.dirname(found), sessionId);
  try {
    if (fs.statSync(extras).isDirectory()) fs.cpSync(extras, path.join(folder, sessionId), { recursive: true });
  } catch {
    /* not there, or not copied: the conversation itself is */
  }
  return { copied: true, file };
}

/**
 * Before the conversation `sessionId` (started in `cwd`) is resumed on the account `to` ({ id, name, dir }, the one the
 * project uses now), having last run on `from` ({ id, name }, as a run noted it): copy it over when that was another
 * account (see carryConversation), looking the old account's folder up with `byId(id)`. Returns null when there is
 * nothing to do (same account, or the old one not known), else { copied, text }: one plain line saying what happened.
 */
export function carryToAccount({ sessionId, cwd, from, to, byId, env = process.env, home = os.homedir() }) {
  const fromId = from?.id;
  if (!fromId || fromId === (to?.id ?? 'default')) return null;
  const old = byId(fromId);
  const oldName = old?.name ?? from.name ?? 'the old account';
  const newName = to?.name ?? 'the new account';
  const carried = old
    ? carryConversation({ sessionId, cwd, from: old, to: to ?? { id: 'default', dir: null }, env, home })
    : { copied: false, reason: `${oldName} is no longer one of Branch Space's Claude accounts` };
  if (carried.same) return null;
  return carried.copied
    ? { copied: true, text: `Claude carries on on ${newName}: copied its earlier conversation there from ${oldName} (which keeps its own copy), so it can pick it up.` }
    : { copied: false, text: `Could not bring the earlier conversation over from ${oldName} to ${newName}: ${carried.reason}.` };
}
