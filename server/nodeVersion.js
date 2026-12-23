// Imported first by the `branch-space` command (bin/branch-space.js) and the server (index.js): with a Node.js older
// than Branch Space needs, they stop at once with a plain message, rather than failing later in some part of the app
// (an older Node starts the server, then misses fetch and other newer functions).

/** The oldest Node.js Branch Space runs on, as in package.json's "engines". */
export const MIN_NODE = [18, 17];

/** What to tell the person when Node.js `version` ("16.20.2") is older than MIN_NODE, else null. */
export function nodeVersionProblem(version = process.versions.node) {
  const [major, minor] = String(version).split('.').map(Number);
  if (major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1])) return null;
  return `Branch Space needs Node.js ${MIN_NODE.join('.')} or newer, and this is Node.js ${version}. ` +
    'Install a newer one (https://nodejs.org, or nvm install --lts) and start Branch Space again.';
}

const problem = nodeVersionProblem();
if (problem) {
  console.error(`branch-space: ${problem}`);
  process.exit(1);
}
