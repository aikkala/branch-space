// The non-Python toolchains a project builds and runs with, found from its files: Node (npm, pnpm, Yarn, Bun),
// Rust/Cargo, Go and C/C++ with CMake. Python environments are projectEnv.js's; this is the rest, so Claude's tasks and
// the chat are told the commands to run, how a new package goes into the branch, never to install anything globally,
// and to name the new packages in the summary ("New packages this branch needs: …", which the branch panel and the
// merge window pick up, see web/src/newPackages.js).
//
// Each toolchain is one entry in TOOLCHAINS: the file that gives it away, and what to say about it. Another is one
// more entry. A project is looked at in its top folder and one folder down (a `web/` frontend beside Python code,
// say); a kind found at the top isn't looked for again below it (workspace members, add_subdirectory).

import fs from 'node:fs';
import path from 'node:path';
import { nodeLock } from './nodeInstall.js';

const sh = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

const has = (folder, f) => fs.existsSync(path.join(folder, f));

/** How each Node package manager adds a package, installs from package.json, and installs globally (never). */
const NODE_MANAGERS = {
  npm: { add: 'npm install <package>', dev: 'npm install --save-dev <package>', install: 'npm install', global: ['npm install -g', 'npm link'], once: 'npx' },
  pnpm: { add: 'pnpm add <package>', dev: 'pnpm add -D <package>', install: 'pnpm install', global: ['pnpm add -g', 'pnpm link --global'], once: 'pnpm dlx' },
  yarn: { add: 'yarn add <package>', dev: 'yarn add --dev <package>', install: 'yarn install', global: ['yarn global add', 'yarn link'], once: 'yarn dlx (Yarn 2+) or npx' },
  bun: { add: 'bun add <package>', dev: 'bun add -d <package>', install: 'bun install', global: ['bun add -g', 'bun link'], once: 'bunx' },
};

/** Up to `n` of the names of a package.json's scripts, the usual ones first. */
function scriptNames(pkg, n = 6) {
  const names = Object.keys(pkg?.scripts ?? {});
  const usual = ['test', 'build', 'lint', 'dev', 'start', 'check', 'typecheck', 'format'];
  return [...usual.filter((u) => names.includes(u)), ...names.filter((s) => !usual.includes(s))].slice(0, n);
}

/**
 * The toolchains. `detect(folder)` returns what was found ({ why, … }) or null; the rest describe it for Claude, each
 * given the found entry `t` (with `dir`: its folder relative to the project, '' for the top) and `cd`, the words that
 * go before a command for a folder other than the top ("cd web && ").
 * - `label(t)`: short words, for the window and Claude ("Node (npm)").
 * - `run(t, cd)`: how to build, test and run things.
 * - `add(t, cd)`: how a new package goes into the branch (its dependency list and lock file), after "If the task
 *   needs a new package, ".
 * - `global`: the global or system-wide installs Claude must never do.
 * - `update(t, cd)`: how the person brings their own copy up to date after merging, for the summary.
 * - `task(t)`, `chat(t)` (optional): one more sentence only a task, or only the chat, is told.
 */
export const TOOLCHAINS = [
  {
    id: 'node',
    detect(folder) {
      if (!has(folder, 'package.json')) return null;
      const pkg = readJson(path.join(folder, 'package.json')) ?? {};
      const lock = nodeLock(folder);
      const named = /^([a-z]+)@/.exec(String(pkg.packageManager ?? ''))?.[1];
      const manager = lock?.tool ?? (NODE_MANAGERS[named] ? named : 'npm');
      return { manager, why: lock?.lock ?? 'package.json', lock: lock?.lock ?? null, scripts: scriptNames(pkg) };
    },
    label: (t) => `Node (${t.manager})`,
    run(t, cd) {
      const m = t.manager;
      if (!t.scripts.length) return `run its scripts with \`${cd}${m} run <script>\``;
      const ex = t.scripts.slice(0, 2).map((s) => `\`${cd}${m} run ${s}\``).join(', ');
      const list = t.scripts.length > 2 ? ` (its scripts include ${t.scripts.join(', ')})` : '';
      return `run its scripts with \`${m} run <script>\`, for example ${ex}${list}`;
    },
    add(t, cd) {
      const m = NODE_MANAGERS[t.manager];
      return `add it with \`${cd}${m.add}\` (\`${m.dev}\` for a tool used only to build or test), so it goes into package.json and ${t.lock ?? 'the lock file'}; run a one-off tool with \`${m.once}\` instead of installing it`;
    },
    chat: (t) => (t.lock && !t.dir ? 'In a branch\'s copy, Branch Space installs the Node packages from the lock file before a command runs.' : ''),
    global: (t) => NODE_MANAGERS[t.manager].global,
    update: (t, cd) => `\`${cd}${NODE_MANAGERS[t.manager].install}\``,
  },
  {
    id: 'cargo',
    detect: (folder) => (has(folder, 'Cargo.toml') ? { why: 'Cargo.toml' } : null),
    label: () => 'Rust (Cargo)',
    run: (t, cd) => `build, test and run it with \`${cd}cargo build\`, \`${cd}cargo test\` and \`${cd}cargo run\` (Cargo builds into this folder's own \`target/\`)`,
    add: (t, cd) => `add it with \`${cd}cargo add <crate>\`, so it goes into Cargo.toml and Cargo.lock`,
    global: () => ['cargo install'],
    update: (t, cd) => `\`${cd}cargo build\``,
  },
  {
    id: 'go',
    detect: (folder) => (has(folder, 'go.mod') ? { why: 'go.mod' } : null),
    label: () => 'Go',
    run: (t, cd) => `build, test and run it with \`${cd}go build ./...\`, \`${cd}go test ./...\` and \`${cd}go run .\``,
    add: (t, cd) => `add it with \`${cd}go get <module>@<version>\` and then \`go mod tidy\`, so it goes into go.mod and go.sum; run a tool with \`go run <module>@<version>\` (or add it with \`go get -tool\`) instead of installing it`,
    global: () => ['go install'],
    update: (t, cd) => `\`${cd}go mod download\``,
  },
  {
    id: 'cmake',
    detect(folder) {
      if (!has(folder, 'CMakeLists.txt')) return null;
      const deps = has(folder, 'vcpkg.json') ? 'vcpkg' : has(folder, 'conanfile.txt') || has(folder, 'conanfile.py') ? 'conan' : null;
      return { why: 'CMakeLists.txt', presets: has(folder, 'CMakePresets.json'), deps };
    },
    label: (t) => `C/C++ (CMake${t.deps ? `, ${t.deps}` : ''})`,
    run(t, cd) {
      const presets = t.presets ? ` (or a preset from CMakePresets.json: \`${cd}cmake --preset <name>\`)` : '';
      return `configure and build it in a \`build/\` folder inside this folder with \`${cd}cmake -S . -B build && cmake --build build\`${presets}, ` +
        `and run its tests with \`${cd}ctest --test-dir build\``;
    },
    add(t) {
      if (t.deps === 'vcpkg') return 'add it to vcpkg.json (and `find_package` in CMakeLists.txt)';
      if (t.deps === 'conan') return 'add it to the conanfile (and `find_package` in CMakeLists.txt)';
      return 'fetch it in CMakeLists.txt with `FetchContent`, pinned to a release; a library that has to be installed on the system instead goes in with `find_package`, ' +
        'and if it isn\'t installed here, don\'t install it: say in your summary that it couldn\'t be tried';
    },
    task: () => 'Keep the build folder out of your commits.',
    global: () => ['sudo apt install', 'brew install', 'cmake --install', 'make install'],
    update(t, cd) {
      if (t.deps === 'vcpkg') return `\`${cd}vcpkg install\``;
      if (t.deps === 'conan') return `\`${cd}conan install . --build=missing\``;
      return `\`${cd}cmake -S . -B build\` (after installing any new system library)`;
    },
  },
];

const BY_ID = new Map(TOOLCHAINS.map((t) => [t.id, t]));
/** Folders not looked in for a toolchain one folder down. */
const SKIP = new Set(['node_modules', 'target', 'build', 'dist', 'vendor', 'venv', 'env', '__pycache__', 'site-packages', 'out', 'bin', 'obj']);
/** At most this many are told, so a folder of many small projects doesn't flood Claude's instructions. */
const MAX = 6;

/**
 * The folders one down from a project's top folder that are looked in for its parts (a `web/` frontend, say): not
 * hidden ones, nor build output, installed packages or environments (SKIP). `top`: the folder's path, or its entries
 * already read (with file types). Sorted by name; [] when it can't be read.
 */
export function subfolders(top) {
  let entries = top;
  if (typeof top === 'string') {
    try {
      entries = fs.readdirSync(top, { withFileTypes: true });
    } catch {
      return [];
    }
  }
  return (entries ?? []).filter((d) => d.isDirectory() && !d.name.startsWith('.') && !SKIP.has(d.name)).map((d) => d.name).sort();
}

/**
 * The toolchains of the project in `folder`: [{ id, dir, why, … }] (`dir`: '' for the top folder, else the folder one
 * down, such as 'web'; `why`: the file it went by), in the order of TOOLCHAINS, top folder first. [] for no folder.
 */
export function projectTools(folder) {
  if (!folder) return [];
  let top;
  try {
    if (!fs.statSync(folder).isDirectory()) return [];
    top = fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = [];
  for (const tc of TOOLCHAINS) {
    const t = tc.detect(folder);
    if (t) found.push({ id: tc.id, dir: '', ...t });
  }
  const atTop = new Set(found.map((t) => t.id));
  const subs = subfolders(top);
  for (const name of subs) {
    for (const tc of TOOLCHAINS) {
      if (atTop.has(tc.id)) continue;
      const t = tc.detect(path.join(folder, name));
      if (t) found.push({ id: tc.id, dir: name, ...t });
    }
  }
  return found.slice(0, MAX);
}

const cdOf = (t) => (t.dir ? `cd ${sh(t.dir)} && ` : '');
const where = (t) => (t.dir ? ` in \`${t.dir}/\`` : '');
const kindOf = (t) => BY_ID.get(t.id);

/** Short words for a found toolchain, with its folder: "Node (npm) in web/". */
export function toolLabel(t) {
  const tc = kindOf(t);
  return tc ? `${tc.label(t)}${t.dir ? ` in ${t.dir}/` : ''}` : '';
}

/** The global installs Claude is told never to do for `tools`, each once. */
export function globalForms(tools) {
  return [...new Set(tools.flatMap((t) => kindOf(t)?.global(t) ?? []))];
}

/** How the person updates their own copy after merging, for each of `tools` ("`npm install`, `cargo build` …"). */
export function toolUpdateHints(tools) {
  return [...new Set(tools.map((t) => kindOf(t)?.update(t, cdOf(t))).filter(Boolean))];
}

/** The rule against installing globally, for `tools` (null without any). */
export function toolsNever(tools) {
  const forms = globalForms(tools);
  if (!forms.length) return null;
  return `Never install anything globally or system-wide (no ${forms.map((f) => `\`${f}\``).join(', ')} or the like): ` +
    'the person\'s computer stays exactly as it is, and what the project needs goes into its own dependency list on the branch.';
}

/**
 * The lines in a task's instructions about `tools` (from projectTools() on the task's folder): for each, the commands
 * to build, test and run with and how a new package goes into the branch. The rule against global installs and the
 * "New packages" line are added by envPrompt() in projectEnv.js, together with the Python environment's.
 */
export function toolsPrompt(tools) {
  return tools.filter(kindOf).map((t) => {
    const tc = kindOf(t);
    const cd = cdOf(t);
    const more = tc.task?.(t) ? ` ${tc.task(t)}` : '';
    return `- It is a ${tc.label(t)} project${where(t)} (found from its \`${t.dir ? `${t.dir}/` : ''}${t.why}\`): ${tc.run(t, cd)}. ` +
      `If the task needs a new package, ${tc.add(t, cd)}.${more}`;
  });
}

/**
 * The lines about the toolchains of another project this task uses (`tools` from projectTools() on its copy `copy`,
 * `name` the project): for each, how to build and test in that copy (every command starts with `cd <copy> && `, so it
 * runs there and not in the task's own folder), how a new package goes into the copy's own dependency list, and
 * never installing globally. The Python environment is depEnvLine()'s (projectEnv.js). [] for no known tools.
 */
export function depToolsPrompt(tools, { name, copy }) {
  if (!copy) return [];
  return (tools ?? []).filter(kindOf).map((t) => {
    const tc = kindOf(t);
    const cd = `cd ${sh(t.dir ? path.join(copy, t.dir) : copy)} && `;
    const never = tc.global(t).map((f) => `\`${f}\``).join(', ');
    return `  ${name} is a ${tc.label(t)} project${where(t)} (found from its \`${t.dir ? `${t.dir}/` : ''}${t.why}\`): in its copy, ${tc.run(t, cd)}. ` +
      `If ${name} needs a new package, ${tc.add(t, cd)}, in its copy; never install globally (no ${never} or the like) or into ${name}'s own folder.`;
  });
}

/**
 * `tools` in a sentence for the chat and files made for the person (see envHow() in projectEnv.js), or ''. `also`: it
 * comes after the sentence about the Python environment.
 */
export function toolsHow(tools, { also = false } = {}) {
  const known = tools.filter(kindOf);
  if (!known.length) return '';
  const parts = known.map((t) => `${toolLabel(t)}: ${kindOf(t).run(t, cdOf(t))}`);
  const more = known.map((t) => kindOf(t).chat?.(t)).filter(Boolean);
  return [`${also ? 'It also builds and runs with these tools' : 'This project builds and runs with these tools'}, found from its files (${parts.join('; ')}).`, ...new Set(more)].join(' ');
}
