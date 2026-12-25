#!/usr/bin/env bash
# Creates a small demo repository with a few branches:
#   feature/farewell   - merges cleanly everywhere
#   feature/formal     - changes the greeting  } these two conflict with each other,
#   feature/excited    - changes the greeting  } but each merges cleanly into main
#   feature/license    - already merged into main (its panel has no "Into main" card)
set -euo pipefail
DIR="${1:-$HOME/branch-space-demo}"
if [ -e "$DIR" ]; then echo "$DIR already exists" >&2; exit 1; fi
mkdir -p "$DIR" && cd "$DIR"
git init -q -b main
git config user.name "Demo" && git config user.email "demo@example.com"

cat > greet.js <<'EOF'
export function greet(name) {
  return `Hello, ${name}`;
}
EOF
cat > greet.test.js <<'EOF'
import { test } from 'node:test';
import assert from 'node:assert';
import { greet } from './greet.js';

test('greets by name', () => {
  assert.match(greet('Ada'), /Ada/);
});
EOF
cat > package.json <<'EOF'
{ "name": "demo", "type": "module", "scripts": { "test": "node --test" } }
EOF
git add -A && git commit -qm "Greeter with a test"
echo "# Demo greeter" > README.md && git add -A && git commit -qm "Add README"

git switch -qc feature/formal
sed -i 's/Hello, \${name}/Good day, \${name}/' greet.js && git commit -qam "Use a formal greeting"

git switch -q main && git switch -qc feature/excited
sed -i 's/Hello, \${name}`/Hello, \${name}!!!`/' greet.js && git commit -qam "Make the greeting excited"

git switch -q main && git switch -qc feature/farewell
cat > farewell.js <<'EOF'
export function farewell(name) {
  return `Goodbye, ${name}`;
}
EOF
git add -A && git commit -qm "Add farewell()"

git switch -q main && git switch -qc feature/license
echo "MIT License" > LICENSE && git add -A && git commit -qm "Add a license"
git switch -q main && git merge -q --no-ff feature/license -m "Merge feature/license"

printf '\nRun `npm test` to test.\n' >> README.md && git commit -qam "Document how to test"
echo "Demo repo ready at $DIR"
