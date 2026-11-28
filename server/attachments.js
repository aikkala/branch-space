import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Files and pictures the person attaches to a task or a chat message. Each is kept in the project's data folder
 * (outside the repository, so it is never committed by accident) as attachments/<id>/<name>; tasks and chat
 * messages keep only the record { id, name, size, type }. Claude is told where the files are and is allowed to
 * read that folder (`--add-dir`); its Read tool shows pictures and PDFs as well as text.
 */

export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const MAX_ATTACHMENTS = 10;
const ID = /^[0-9a-f]{16}$/;

/** The folder every attachment of the project (data folder `dataDir`) is kept in. */
export const attachmentsDir = (dataDir) => path.join(dataDir, 'attachments');

/** A file name that is safe to keep on disk, close to the one the person's file had. */
export function safeFileName(name) {
  const base = path.basename(String(name ?? '').replace(/\\/g, '/')).replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '_').trim();
  const clean = base.replace(/^\.+/, '').slice(-120);
  return clean || 'file';
}

/** Keep the file `data` (a Buffer) the person attached; returns its record. */
export function saveAttachment(dataDir, { name, type, data }) {
  if (!Buffer.isBuffer(data) || !data.length) throw new Error('That file is empty');
  if (data.length > MAX_ATTACHMENT_BYTES) throw new Error(`That file is too big: files can be up to ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB`);
  const id = randomBytes(8).toString('hex');
  const file = safeFileName(name);
  const dir = path.join(attachmentsDir(dataDir), id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, file), data);
  return { id, name: file, size: data.length, type: String(type ?? '').slice(0, 100) || 'application/octet-stream' };
}

/** Where the attachment `a` is on disk, or null when it isn't there (any more). */
export function attachmentPath(dataDir, a) {
  if (!a || !ID.test(String(a.id ?? ''))) return null;
  const file = path.join(attachmentsDir(dataDir), a.id, safeFileName(a.name));
  return fs.existsSync(file) ? file : null;
}

/** The attachment with id `id`, found on disk: { id, name, path }, or null. */
export function findAttachment(dataDir, id) {
  if (!ID.test(String(id ?? ''))) return null;
  const dir = path.join(attachmentsDir(dataDir), id);
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return null;
  }
  return names[0] ? { id, name: names[0], path: path.join(dir, names[0]) } : null;
}

/**
 * The attachment records the page sent (`list`), checked: only ones that are really kept here, at most
 * MAX_ATTACHMENTS, each once. Returns [] for none.
 */
export function cleanAttachments(dataDir, list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const a of list) {
    const found = findAttachment(dataDir, a?.id);
    if (!found || seen.has(found.id)) continue;
    seen.add(found.id);
    let size = Number(a.size);
    if (!Number.isFinite(size)) size = fs.statSync(found.path).size;
    out.push({ id: found.id, name: found.name, size, type: String(a.type ?? '').slice(0, 100) || 'application/octet-stream' });
  }
  if (out.length > MAX_ATTACHMENTS) throw new Error(`Attach at most ${MAX_ATTACHMENTS} files`);
  return out;
}

/**
 * Copy the attachments `list` of one project (data folder `fromDir`) into another's (`toDir`), for a task sent
 * there; returns their records in the other project (each with a new id). Files no longer there are left out.
 */
export function copyAttachments(fromDir, toDir, list) {
  const out = [];
  for (const a of list ?? []) {
    const file = attachmentPath(fromDir, a);
    if (!file) continue;
    out.push(saveAttachment(toDir, { name: a.name, type: a.type, data: fs.readFileSync(file) }));
  }
  return out;
}

/** Every attachment in `lists` (arrays of records, or null), each once, in order. */
export function allAttachments(...lists) {
  const seen = new Set();
  return lists.flat().filter((a) => a?.id && !seen.has(a.id) && seen.add(a.id));
}

/**
 * What Claude is told about the attached files: where each one is, to open it with the Read tool. Empty when
 * there are none (or none is there any more).
 */
export function attachmentsPrompt(dataDir, list, { intro = 'The person attached these files' } = {}) {
  const found = (list ?? []).map((a) => ({ a, file: attachmentPath(dataDir, a) })).filter((x) => x.file);
  if (!found.length) return '';
  return [
    `${intro} (they are outside the project folder and are not part of the project unless the request says to add them):`,
    ...found.map(({ a, file }) => `- ${a.name}: ${file}`),
    'Open each one with the Read tool (it shows pictures and PDFs too) before you start: they are part of the request.',
  ].join('\n');
}
