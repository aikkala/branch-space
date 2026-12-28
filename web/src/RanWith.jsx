import { useState } from 'react';
import { RunDepsLine, UsedTags } from './RunDeps.jsx';
import { ProjectVarList, useRunSetup } from './RunVars.jsx';
import { ownEnvList, previewRanWith } from './runVars.js';
import { ranWithParts, ranWithRestWords, ranWithTitle, rememberTechOpen, techOpenAtFirst } from './techDetails.js';

/**
 * A started or queued run's whole environment, said once, in one small card at the top of the run (a Console run, a
 * chat's command card): "Ran with" ("Will run with" before it starts), then on one summary line what it ran in (conda
 * environment “fit”, "+ this branch’s own packages" for an overlay), the variables set for this run only in amber (each
 * a chip with its own notes, such as "instead of the project’s “online”"; the first few, then "+N more") and a coloured
 * tag for each other project it used. Under that line a fold (open or folded as the person left it last, in this
 * browser; open at first when another project has a warning) lists every variable, the project's and the run's merged
 * in one list with a replaced project value struck through, then each other project with its ecosystem, branch, commit
 * and warnings. No fold when it would add nothing to the summary line, and nothing at all when there is nothing to say.
 *
 * `ran`: what it ran with (see ranWith on the server). `will`: it hasn't started, so what it will run with is built
 * from the project's setup now and `own`, its own rows (see rowsFrom). `deps`: the other projects it used (or will
 * use). `label`: the heading, when neither "Ran with" nor "Will run with" fits (an open terminal: "Runs with").
 */
export function RanWith({ ran = null, will = false, own = [], deps = [], label = null }) {
  const setup = useRunSetup();
  const env = will ? previewRanWith(setup?.env, setup?.vars, own) : ran;
  const parts = ranWithParts(env, deps);
  const [open, setOpen] = useState(() => techOpenAtFirst() || parts.warned);
  if (parts.empty) return null;
  const mine = ownEnvList(env);
  const rest = ranWithRestWords(parts);
  const title = ranWithTitle({ fold: parts.fold, overridden: parts.overridden, will });
  const line = (
    <>
      <span className="ran-with-head">{label ?? (will ? 'Will run with' : 'Ran with')}</span>
      {parts.env && <span className="ran-with-env">{parts.env}</span>}
      {mine.slice(0, parts.shown).map((v) => (
        <span key={v.name} className="run-env-var">
          <code className={v.secret ? 'ran-with-secret' : undefined}>{v.text}</code>
          {(v.empty || v.note) && <span className="run-env-note muted">({[v.empty ? 'empty' : '', v.note].filter(Boolean).join(', ')})</span>}
        </span>
      ))}
      {parts.more > 0 && <span className="ran-with-more">+{parts.more} more</span>}
      <UsedTags deps={deps} bare will={will} />
      {rest && <span className="ran-with-rest muted">{rest}</span>}
    </>
  );
  if (!parts.fold) {
    return (
      <div className="ran-with-block small">
        <div className="ran-with-line" title={title}>{line}</div>
      </div>
    );
  }
  return (
    <details className="ran-with-block small" open={open}
             onToggle={(e) => {
               // (Only the person's own click is remembered, not the browser telling of the open it was drawn with.)
               const now = e.currentTarget.open;
               if (now === open) return;
               setOpen(now);
               rememberTechOpen(now);
             }}>
      <summary className="ran-with-line" title={title}>{line}</summary>
      {open && (
        <div className="ran-with-all">
          <ProjectVarList ran={env} />
          <RunDepsLine deps={deps} ran={!will} />
        </div>
      )}
    </details>
  );
}
