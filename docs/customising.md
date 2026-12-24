# Customising Branch Space

You can change Branch Space with Branch Space. The app you are using stays as it is until you switch to your version.

1. Press **Customise Branch Space…** on the start screen or in the project menu. It makes a copy of its own code in
   `~/.branch-space/my-branch-space` and opens it as a project.
2. Describe what you'd like and let Claude build it on a branch, as in any other project.
3. To try the branch before merging it, select it and press **Switch to this branch**.
4. Merge it into your copy's main line and press **Use my version**. The app restarts on your version, with the same
   projects open.
5. If others could use it too, press **Suggest this to Branch Space**. After you have checked the text, it opens a PR
   from your GitHub fork (this needs the GitHub CLI).

Work on one customisation at a time, and keep it to a single idea: suggestions that mix unrelated changes are likely
to be turned down. If you only have an idea, use **Settings → App → Report an issue…** instead.

## Window places

Each window's put-back button returns it to its usual place. Right-click it (long-press on a touch screen) to make the
window's current place and size its usual place, or to go back to the built-in one. This is saved per browser, for
every project.

## Updates

While you run your version, **Update app** merges official updates into it and keeps your changes. If the two clash,
the app stays on the version it had. Ask Claude, in your customised copy, to bring in the latest official version and
resolve the conflicts, then press **Use my latest version**.

## Going back to the official version

Press **Go back to the official version** in the app. Your customised copy is kept.

If your version broke the app, stop it and run:

```bash
branch-space --official
```

If that command is broken too, run `~/.branch-space/back-to-official.sh`.

A version that can't be installed, or that crashes right after starting, is undone automatically.

## What happens in git

There are two clones:

- **`~/.branch-space/my-branch-space`** is your customised copy. Its `origin` is the official repository; leave that as
  it is. Otherwise treat it as any clone: edit, commit, rebase and pull by hand if you like. The buttons use whatever
  is committed.
- **`~/.branch-space/app`** is the installed copy that runs. Don't edit it: updates and version switches can throw your
  edits away.

**Use my version** fetches your copy's `main` into the installed copy as the branch `my-version`. **Switch to this
branch** does the same as `trying-a-branch`. Suggestions are pushed to `suggestion/<title>` in your fork; adding later
changes force-pushes that branch, so make fixes in your copy, not there.

If you rebase or amend `main` while the app runs your version, go back to the official version before you use yours
again. Otherwise a commit you dropped can come back.

## Risky changes

For a change to how Branch Space stores its data, run the branch as a [separate test
copy](running.md#a-separate-test-copy) instead of switching to it. In the branch's folder:

```bash
npm install && npm run build
node bin/branch-space.js --home ~/branch-space-test
```
