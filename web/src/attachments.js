// Files and pictures attached to a new task or a chat message: the checks made before sending them, and how they
// are shown. The files themselves are kept by the server (server/attachments.js).

// Keep in line with server/attachments.js.
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const MAX_ATTACHMENTS = 10;

/** A file's size in plain words: "840 bytes", "12 KB", "3.4 MB". */
export function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} byte${n === 1 ? '' : 's'}`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Whether the attachment is a picture the page can show. */
export const isImage = (a) => /^image\/(png|jpe?g|gif|webp|bmp|avif)$/i.test(String(a?.type ?? '')) || /\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(String(a?.name ?? ''));

/**
 * Which of `files` (each { name, size }) can be attached next to the `already` attached ones: { ok, problems },
 * where problems are plain sentences about the files left out (too big, empty, too many).
 */
export function checkFiles(files, already = 0) {
  const ok = [];
  const problems = [];
  for (const f of files) {
    if (!f.size) problems.push(`${f.name} is empty.`);
    else if (f.size > MAX_ATTACHMENT_BYTES) problems.push(`${f.name} is too big: files can be up to ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB.`);
    else if (already + ok.length >= MAX_ATTACHMENTS) problems.push(`${f.name} was left out: at most ${MAX_ATTACHMENTS} files can be attached.`);
    else ok.push(f);
  }
  return { ok, problems };
}

/** The name to give a picture pasted from the clipboard (it has no real name of its own). */
export function pastedName(file, when = new Date()) {
  if (file.name && file.name !== 'image.png') return file.name;
  const ext = (String(file.type).split('/')[1] || 'png').replace('jpeg', 'jpg').replace(/[^\w]/g, '');
  const pad = (n) => String(n).padStart(2, '0');
  return `pasted-${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}-${pad(when.getHours())}${pad(when.getMinutes())}${pad(when.getSeconds())}.${ext}`;
}
