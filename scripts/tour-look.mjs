// The phone tour's --look: has the real Claude Code (`claude -p`, read-only) look at the screenshots, a few screens at a
// time, and say what looks wrong on each. This is the only part of the tour that uses the real `claude` (and so the
// person's usage); the sealed-off test copy keeps its stand-in that does nothing.

import { spawn } from 'node:child_process';

// Claude may read the pictures (and list the folder), nothing else.
export const LOOK_TOOLS = 'Read,Glob';
export const LOOK_BLOCKED = 'Bash,Edit,Write,NotebookEdit,MultiEdit,WebFetch,WebSearch,Task';

/** The screenshots (rows that have one) in groups of about `size`, each screen's pictures kept together. */
export function lookBatches(rows, size = 10) {
  const byScreen = new Map();
  for (const r of rows) if (!r.error && r.file) byScreen.set(r.screen, [...(byScreen.get(r.screen) ?? []), r]);
  const batches = [];
  let current = [];
  for (const shots of byScreen.values()) {
    if (current.length && current.length + shots.length > size) { batches.push(current); current = []; }
    current.push(...shots);
  }
  if (current.length) batches.push(current);
  return batches;
}

/** What Claude is asked for one group of screenshots (files in the folder it runs in). */
export function lookPrompt(batch) {
  const list = batch.map((r) => `- ${r.file}: the screen "${r.screen}" at ${r.size}${r.keyboardOpen ? ' with the on-screen keyboard open (the screen is 300px shorter)' : ''}${r.touch ? ' (a phone)' : ' (a computer, with a mouse)'}`).join('\n');
  return `You are checking the layout of a web app called Branch Space (it draws a project's git branches as lines, with
windows for chat, tasks, settings and so on; its look is dark, a "space" theme). These are screenshots of it, taken
by an automatic tour of every screen at phone and desktop sizes, in this folder:

${list}

Open every one of these files with the Read tool and look at it carefully. For each, write down what looks wrong in
the layout, such as:
- things drawn on top of each other, or covering each other
- text cut off or clipped by its box, or ending in "…" where the whole text matters
- buttons whose label breaks onto two lines, or rows of buttons broken onto two rows untidily
- odd spacing: things squeezed together, misaligned, or with large uneven gaps
- a screen that looks crowded, or strangely empty
- something hard to read (low contrast, too small) or out of place
Only mention real problems a person would notice; say nothing about the sample text's content or the colours of the
theme as such. Keep each problem to one short plain sentence (no code, no CSS), saying where on the screen it is.

Answer with only a JSON object, nothing before or after it, with one key per file name and a list of problems as its
value (an empty list when it looks fine), at most 5 per file, most important first. For example:
{"chat-390x844.png": ["The Send button covers the end of the text box at the bottom right."], "chat-360x740.png": []}`;
}

/** Claude's answer as { file: [problem, …] } for the files asked about; throws when there's no usable JSON in it. */
export function parseLook(text, files) {
  const s = String(text ?? '');
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('Claude did not answer with a list of problems.');
  const found = JSON.parse(s.slice(start, end + 1));
  const out = {};
  for (const f of files) {
    const v = found[f];
    out[f] = Array.isArray(v) ? v.map((x) => String(x).replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 6) : null;
  }
  return out;
}

/** The environment for the real claude: the person's own, minus API keys (the subscription login is used, as the app does). */
export function lookEnv(env = process.env) {
  const out = { ...env, ENABLE_CLAUDEAI_MCP_SERVERS: 'false' };
  for (const k of Object.keys(out)) if (/^BRANCH_SPACE_/.test(k) || k === 'ANTHROPIC_API_KEY' || k === 'ANTHROPIC_AUTH_TOKEN' || k === 'CLAUDECODE') delete out[k];
  return out;
}

/** The command line for one look (read-only, no MCP servers). */
export function lookArgs(model = null) {
  return ['-p', '--output-format', 'json', '--allowedTools', LOOK_TOOLS, '--disallowedTools', LOOK_BLOCKED, '--strict-mcp-config', ...(model ? ['--model', model] : [])];
}

/**
 * Runs the real claude once, read-only, in `folder` with `prompt` (also used by --sense, see tour-sense.mjs). Resolves to
 * its answer's text; rejects with a short reason when it fails or gives no answer within `timeout` ms.
 */
export function runOnce({ bin, folder, prompt, model, timeout }) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, lookArgs(model), { cwd: folder, env: lookEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error(`no answer within ${Math.round(timeout / 60000)} minutes`)); }, timeout);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    child.on('error', (err) => { clearTimeout(timer); reject(new Error(`could not start ${bin}: ${err.message}`)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      let reply = null;
      try { reply = JSON.parse(stdout); } catch { /* not JSON */ }
      if (code !== 0 || !reply || reply.is_error) reject(new Error((reply?.result || stderr.trim().split('\n').pop() || `claude ended with code ${code}`).slice(0, 300)));
      else resolve(reply.result ?? '');
    });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
  });
}

/**
 * Has Claude look at every screenshot in `rows` (files in `folder`), `parallel` groups at a time. Sets `look` on each
 * row: a list of problems (empty when it looks fine), or { error } when that group's look failed.
 */
export async function lookAtScreenshots(rows, { folder, bin = process.env.CLAUDE_BIN || 'claude', model = null, parallel = 3, size = 10, timeout = 15 * 60000, log = () => {} }) {
  const batches = lookBatches(rows, size);
  let next = 0, done = 0;
  const worker = async () => {
    for (let i = next++; i < batches.length; i = next++) {
      const batch = batches[i];
      const files = batch.map((r) => r.file);
      try {
        const found = parseLook(await runOnce({ bin, folder, prompt: lookPrompt(batch), model, timeout }), files);
        for (const r of batch) r.look = found[r.file] ?? { error: 'Claude did not say anything about this picture' };
      } catch (err) {
        for (const r of batch) r.look = { error: err.message };
      }
      done += 1;
      log(`Claude looked at ${done} of ${batches.length} groups of screenshots.`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, batches.length) }, worker));
}
