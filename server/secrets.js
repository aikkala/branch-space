// Blanking obvious secrets out of console text before Claude is given it (see Consoles.ownFor and the notes in
// chatRuns.js). The person still sees their own text unchanged: only Claude's copy is blanked. This is a safety net for
// things typed on a command line or printed in output (a database password after -p, `password=…`, `token: …`, an
// Authorization header, a password inside a web address); the sudo password box and hidden typing never put a
// password in the text in the first place.

/** What a blanked secret is replaced with, in Claude's copy. */
export const HIDDEN = '[hidden]';

// Database tools that take the password glued to -p (mysql -pS3cret); elsewhere -p means something else (mkdir -p).
const DB_TOOLS = /\b(mysql\w*|mariadb\w*|mysqldump|mysqladmin|mysqlimport|mysqlshow|mysqlcheck|mysqlpump|mysqlsh)\b/i;
// The words that make a setting a secret: password=…, DB_PASSWORD: …, client_secret=…, GITHUB_TOKEN=…, X-Api-Key: …
const SECRET_WORD = '(?:password|passwd|passphrase|token|secret|api[_-]?key|apikey|access[_-]?key|private[_-]?key|auth[_-]?key)';
// `name=value` or `name: value` (the name may be quoted, as in JSON), the value up to a space, a quote or a separator.
const SETTING = new RegExp(`((?:^|[^\\w])[\\w.-]*?${SECRET_WORD}(?:[_.-][\\w.-]*|key|id)?["']?[ \\t]*[=:][ \\t]*)("[^"\\n]*"|'[^'\\n]*'|[^\\s"'&;,]+)`, 'gi');
// `--password value`, `--token value`, `--api-key value` (the value after a space).
const FLAG = new RegExp(`((?:^|\\s)--?[\\w-]*${SECRET_WORD}[\\w-]*)([ \\t]+)(?!-)("[^"\\n]*"|'[^'\\n]*'|\\S+)`, 'gi');
// An Authorization header (Bearer, Basic, Token …): the credentials after the scheme.
const AUTH = /(\b(?:proxy-)?authorization[ \t]*:[ \t]*)(?:(bearer|basic|token|digest|bot|apikey)[ \t]+)?("[^"\n]*"|'[^'\n]*'|[^\s'",]+)/gi;
// A password inside a web address: https://ann:S3cret@example.com.
const URL_PASSWORD = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@'"]+:)([^\s@/'"]+)@/gi;

/** A value made blank, keeping its quotes so the line still reads the same. */
function blankValue(value) {
  const q = value[0];
  return (q === '"' || q === "'") && value.length > 1 && value.endsWith(q) ? `${q}${HIDDEN}${q}` : HIDDEN;
}

/**
 * `text` (a command, or what it printed) with obvious secrets blanked out: a database tool's `-p<password>`, sshpass's
 * `-p`, redis-cli's `-a`, settings such as `password=…`, `passwd=…`, `token=…`, `secret=…`, `api_key=…` (also with `:`
 * and in JSON or headers), flags such as `--password …`, Authorization headers and passwords inside web addresses.
 * Only a guess at what is secret: it errs on the side of blanking.
 */
export function blankSecrets(text) {
  if (text == null) return text;
  let out = String(text);
  if (!out) return out;
  out = out.replace(URL_PASSWORD, (_m, head) => `${head}${HIDDEN}@`);
  out = out.replace(AUTH, (_m, head, scheme) => `${head}${scheme ? `${scheme} ` : ''}${HIDDEN}`);
  out = out
    .split('\n')
    .map((line) => {
      let l = line;
      if (DB_TOOLS.test(l)) l = l.replace(/(^|\s)-p(?!\s|$)("[^"]*"|'[^']*'|\S+)/g, (_m, lead) => `${lead}-p${HIDDEN}`);
      if (/\bsshpass\b/.test(l)) l = l.replace(/(\s-p)[ \t]*("[^"]*"|'[^']*'|\S+)/g, (_m, flag) => `${flag} ${HIDDEN}`);
      if (/\bredis-cli\b/.test(l)) l = l.replace(/(\s-a)[ \t]+("[^"]*"|'[^']*'|\S+)/g, (_m, flag) => `${flag} ${HIDDEN}`);
      return l;
    })
    .join('\n');
  out = out.replace(SETTING, (m, head, value) => (value.includes(HIDDEN) ? m : `${head}${blankValue(value)}`));
  out = out.replace(FLAG, (m, flag, gap, value) => (value.includes(HIDDEN) ? m : `${flag}${gap}${blankValue(value)}`));
  return out;
}
