// Branch Space: import's half of runDepsNode.cjs for Node versions without module.registerHooks (20.6 to 22.14),
// registered with module.register. The same resolve step, run on Node's loader thread.
import { createRequire } from 'node:module';

const { makeResolve } = createRequire(import.meta.url)('./hooks.cjs');

let step = null;

export function initialize(map) {
  step = makeResolve(Array.isArray(map) ? map : []);
}

export async function resolve(specifier, context, next) {
  return step ? step(specifier, context, next) : next(specifier, context);
}
