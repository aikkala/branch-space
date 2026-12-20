'use strict';
// Branch Space: for one command, the packages in a map load from a copy of another project's branch instead of
// wherever node_modules says (see server/runDepAdapters.js). A preload made for that command calls install(map); it
// is loaded with NODE_OPTIONS=--require <preload>, so the Node processes the command starts get it too. Nothing on
// disk changes: only how these processes resolve those package names.
//
// map: [{ name, anchor, copy, own }]: `name` the package's name; `anchor` a folder of Branch Space's own whose
// node_modules/<name> leads to the copy (so the package's "exports" and "main" are read as usual); `copy` the copy's
// folder; `own` the other project's own folder, where the copy's own dependencies are looked for when the copy has
// no node_modules of its own (as with `npm link`, which loads them from that folder).
//
// require() goes through Module._resolveFilename (every Node version). import goes through in-thread hooks
// (module.registerHooks, Node 22.15+ and 23.5+), else hooks on the loader thread (module.register, Node 20.6+); on an
// older Node, import keeps loading the package from node_modules, which is said once on stderr.

const path = require('node:path');
const { pathToFileURL, fileURLToPath } = require('node:url');
const Module = require('node:module');

const MARK = Symbol.for('branch-space.run-deps');

function bare(spec) {
  return typeof spec === 'string' && !!spec && !spec.startsWith('.') && !spec.startsWith('/') && !spec.startsWith('node:') && !/^[a-zA-Z][\w+.-]*:/.test(spec) && !path.isAbsolute(spec);
}

function inside(p, root) {
  return p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

function entryFor(map, spec) {
  if (!bare(spec)) return null;
  return map.find((m) => spec === m.name || spec.startsWith(`${m.name}/`)) || null;
}

function fromUrl(u) {
  try {
    return u && String(u).startsWith('file:') ? fileURLToPath(u) : null;
  } catch {
    return null;
  }
}

/** The same place in the other project's own folder as `file` (a file inside one of the copies), or null. */
function mirror(map, file) {
  if (!file) return null;
  const m = map.find((e) => inside(file, e.copy));
  return m ? path.join(m.own, path.relative(m.copy, file)) : null;
}

const notFound = (err) => err && (err.code === 'MODULE_NOT_FOUND' || err.code === 'ERR_MODULE_NOT_FOUND');

/** The hooks' resolve step, for both kinds of hooks (`next` may return a promise: then so does this). */
function makeResolve(map) {
  return function resolve(specifier, context, next) {
    const hit = entryFor(map, specifier);
    if (hit) return next(specifier, { ...context, parentURL: pathToFileURL(path.join(hit.anchor, 'index.js')).href });
    const from = bare(specifier) ? mirror(map, fromUrl(context && context.parentURL)) : null;
    if (!from) return next(specifier, context);
    const again = () => next(specifier, { ...context, parentURL: pathToFileURL(from).href });
    let out;
    try {
      out = next(specifier, context);
    } catch (err) {
      if (notFound(err)) return again();
      throw err;
    }
    return out && typeof out.then === 'function' ? out.catch((err) => (notFound(err) ? again() : Promise.reject(err))) : out;
  };
}

function install(map) {
  if (!Array.isArray(map) || !map.length || globalThis[MARK]) return;
  globalThis[MARK] = true;
  // require(): ask Node to resolve the name from the anchor folder; a dependency of the copy it can't find there is
  // looked for from the other project's own folder. (Node's require() step calls this one, also under registerHooks.)
  const original = Module._resolveFilename;
  Module._resolveFilename = function (request, parent, isMain, options) {
    const hit = entryFor(map, request);
    if (hit) return original.call(this, request, parent, isMain, { ...(options || {}), paths: [hit.anchor] });
    try {
      return original.call(this, request, parent, isMain, options);
    } catch (err) {
      const from = notFound(err) && bare(request) ? mirror(map, parent && parent.filename) : null;
      if (!from) throw err;
      return original.call(this, request, parent, isMain, { ...(options || {}), paths: [path.dirname(from)] });
    }
  };
  // import: in-thread hooks where Node has them (require() is left to the step above), else on the loader thread.
  if (typeof Module.registerHooks === 'function') {
    const step = makeResolve(map);
    Module.registerHooks({ resolve: (specifier, context, next) => ((context && context.conditions || []).includes('require') ? next(specifier, context) : step(specifier, context, next)) });
    return;
  }
  if (typeof Module.register === 'function') {
    try {
      Module.register(pathToFileURL(path.join(__dirname, 'hooks.mjs')).href, { data: map });
      return;
    } catch {
      /* said below */
    }
  }
  process.stderr.write(`Branch Space: this Node (${process.version}) can't redirect import of ${map.map((m) => m.name).join(', ')}: only require() uses the chosen branch.\n`);
}

module.exports = { install, makeResolve };
