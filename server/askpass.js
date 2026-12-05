// The small helper sudo runs when a command in a console needs the person's password (see SUDO_ASKPASS in
// consoles.js). sudo starts it with its question ("[sudo] password for ann: ") and reads the password from what it
// prints. It asks Branch Space, which shows a password box in the console, and passes on exactly what the person
// typed. It never writes the password anywhere else. Ending with an error means "no password" (the person
// cancelled), and sudo then fails as it would without one.
import net from 'node:net';

const socket = process.env.BRANCH_SPACE_ASKPASS;
const key = process.env.BRANCH_SPACE_ASKPASS_KEY;
if (!socket || !key) process.exit(1);

const conn = net.createConnection(socket);
let reply = '';
conn.setEncoding('utf8');
conn.on('connect', () => conn.write(`${JSON.stringify({ key, prompt: process.argv[2] ?? '' })}\n`));
conn.on('data', (d) => {
  reply += d;
});
conn.on('error', () => process.exit(1));
conn.on('close', () => {
  let answer = null;
  try {
    answer = JSON.parse(reply.split('\n')[0]);
  } catch {
    process.exit(1);
  }
  if (typeof answer?.password !== 'string') process.exit(1);
  process.stdout.write(`${answer.password}\n`, () => process.exit(0));
});
