// Run with: npm test
// Blanking obvious secrets out of console text before Claude sees it (see server/secrets.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HIDDEN, blankSecrets } from './secrets.js';

const cases = [
  // A database tool's password glued to -p; -p alone (it asks) and -p for other tools stay.
  ['mysql -u root -pS3cret mydb', `mysql -u root -p${HIDDEN} mydb`],
  ['mysqldump -p"my pass" db > out.sql', `mysqldump -p${HIDDEN} db > out.sql`],
  ['mariadb -uroot -ps3cr3t', `mariadb -uroot -p${HIDDEN}`],
  ['mysql -u root -p mydb', 'mysql -u root -p mydb'],
  ['mkdir -p build/out', 'mkdir -p build/out'],
  ['sshpass -p hunter2 ssh host', `sshpass -p ${HIDDEN} ssh host`],
  ['redis-cli -a s3cret ping', `redis-cli -a ${HIDDEN} ping`],
  // Settings, with = or :, quoted or not, in JSON and in web addresses' queries.
  ['password=abc&token=xyz&x=1', `password=${HIDDEN}&token=${HIDDEN}&x=1`],
  ['passwd=xyz', `passwd=${HIDDEN}`],
  ['export DB_PASSWORD=hunter2 && run', `export DB_PASSWORD=${HIDDEN} && run`],
  ['GITHUB_TOKEN=ghp_abc npm publish', `GITHUB_TOKEN=${HIDDEN} npm publish`],
  ["client_secret='very secret'", `client_secret='${HIDDEN}'`],
  ['api_key: sk-123', `api_key: ${HIDDEN}`],
  ['API-KEY=1', `API-KEY=${HIDDEN}`],
  ['{"password": "abc", "user": "ann"}', `{"password": "${HIDDEN}", "user": "ann"}`],
  ['X-Api-Key: 999', `X-Api-Key: ${HIDDEN}`],
  // Flags with the value after a space or =.
  ['tool --token abc123 --verbose', `tool --token ${HIDDEN} --verbose`],
  ['tool --password="p w"', `tool --password="${HIDDEN}"`],
  // Authorization headers, on a command line or in output.
  ['curl -H "Authorization: Bearer abc.def" https://x.io', `curl -H "Authorization: Bearer ${HIDDEN}" https://x.io`],
  ['Authorization: Basic dXNlcjpwYXNz', `Authorization: Basic ${HIDDEN}`],
  ['authorization:abc', `authorization:${HIDDEN}`],
  // A password inside a web address.
  ['git clone https://ann:S3cret@github.com/a/b', `git clone https://ann:${HIDDEN}@github.com/a/b`],
  // Ordinary text stays as it was, prompts too.
  ['Password:', 'Password:'],
  ['Enter password: ', 'Enter password: '],
  ['max_tokens=100 tokenizer: bpe', 'max_tokens=100 tokenizer: bpe'],
  ['npm test -- --watch', 'npm test -- --watch'],
  ['the password was wrong', 'the password was wrong'],
];

test('obvious secrets on a command line or in output are blanked; ordinary text is left alone', () => {
  for (const [text, want] of cases) assert.equal(blankSecrets(text), want, text);
});

test('several lines are each blanked, and nothing that is not text breaks it', () => {
  assert.equal(blankSecrets('ok\npassword=a\nmysql -pX\n'), `ok\npassword=${HIDDEN}\nmysql -p${HIDDEN}\n`);
  assert.equal(blankSecrets(''), '');
  assert.equal(blankSecrets(null), null);
  assert.equal(blankSecrets(undefined), undefined);
  assert.equal(blankSecrets(42), '42');
});
