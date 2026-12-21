# Branch Space

Git branches drawn as lines flowing through space. Claude writes the code.

- **Click a commit dot** or **"New branch from here"** on a branch. Describe what the branch should do, and Claude
  starts working on it in the background. While it works, the branch pulses grey.
- **"Add more work to this branch"** (just below) gives Claude more to do on the branch itself instead of starting
  a new one: good for follow-ups and fixes to the same piece of work.
- **Colours**: when idle, every branch is coloured by whether it merges cleanly into the default branch
  (green), conflicts with it (red), or is already merged (dim). While you **drag a branch's end-dot**, every other
  branch is recoloured relative to the branch you are dragging.
- **Main line**: the branch finished work goes into and new work starts from. Branch Space uses the branch GitHub
  treats as the project's default, or else `main`/`master`/…; to use another one (say `release`), pick it under
  **Settings → Main line**. The choice is kept with the project.
- **Releases**: mark a point as a version people can use, such as **v1.4**: **Mark as release…** in a commit's side
  panel, or **Mark the newest main as release…** in the main line's. Branch Space suggests the next name and drafts
  release notes listing the work merged since the last release, using the short note Claude writes
  for each finished task (kept in the merge when a branch is merged, so a branch with several tasks gives a line for
  each; work that changes nothing people see is left out, and older work goes by its branch's name); change anything
  before marking. The release shows
  as a small flag on that commit (click it for the notes) and, if you tick it, goes to GitHub too, as a GitHub Release
  with the notes on the project's Releases page (a fix for an older release isn't made GitHub's "latest"). Releases
  are git tags, so ones made elsewhere show up as well.
- **Fixing a release**: **🔧 Fix v1.4…** under a release starts a branch (`fix/v1.4`) from that release exactly as it
  was, without the work merged since, and Claude is told to keep the change small. The branch's side panel then walks
  through the rest: mark the fixed version (suggested as **v1.4.1**, with notes listing only the fix) and bring the
  fix into the main line too, so the next release has it.
- **Drop** it on another branch to merge it into that branch. While you drag, a faint grey line carries the main
  line on from its end-dot to the right edge of the picture: dropping anywhere on it counts as dropping on the main
  line, so a branch far ahead of main (such as an autopilot branch) needn't be dragged all the way back. Another
  branch's line or dot that it passes still takes its own drops. If they conflict, you can let Claude resolve the
  conflict on a new `resolve/…` branch, then drag that branch in.
- **Branches joined as one step**: a finished branch normally joins the main line with all its steps (**Keep all
  steps**); with **Combine into one step** (Settings, or the link under the merge button, just for that merge) all its
  changes go in as one new step. The picture then puts a ring around that step and draws a **dotted line** to it from
  the branch, where a normal merge has a dashed one; under the ring it says how many steps were combined, such as *5
  steps in one*. Point at the line or the ring to see which branch it was, or click to look at the step. The line
  starts where the branch was when it was combined, so work added later carries on past it (a small dotted ring then
  marks the last step that went in). Features combined into an autopilot round get the same line to the round. When
  the branch's steps aren't in the picture (it was removed, or they are folded away with the older history), the ring
  has the branch's name instead. PRs accepted with **Squash and merge** on GitHub's website get the ring and the line
  too, once the app has noticed them and downloaded the main line (ones accepted up to a month before the app was
  started are looked at as well). GitHub doesn't say how a PR was accepted, so the app works it out from the step
  itself, and shows nothing when it can't be sure.
- **Unfinished branches**: if Claude's work on a branch failed or was interrupted (for example the app was closed
  while it worked), the branch's end-dot gets a dashed red ring and the label says **Unfinished**. Merging such a
  branch always asks "Merge unfinished work?" first. **Continue this task** in its side panel lets Claude carry on
  on the same branch: it first picks up its own earlier conversation, so it remembers what it was doing; if that
  can't be done (for example the conversation was lost), it gets the original task again and finishes what is
  already there. **Continue with another model…** next to it (in the side panel and in the task's details on the task
  list) opens the model and reasoning-level picker and carries on right away with what you pick, on the same branch
  and in the same conversation; the task keeps that model for later continues and answers. Handy when Claude stopped
  at a usage limit that applies to one model only: when its message names the model (say, *The Fable limit is used
  up; other models may still work*), the picker says so and starts on another model. Autopilot still just waits for
  the limit to reset. Each earlier attempt (its last message and where its full record is kept) stays listed under
  **Earlier attempts** in the side panel. **Start over from** throws the unfinished work away and gives Claude the
  same task again from the branch you pick (the main line to begin with), for when a task was started from the wrong
  branch. You can also open the task on the task list and choose **Put back in the list**.
- **Progress bar**: early on, Claude writes down its plan as a few steps and ticks each one off as it goes. The
  branch's side panel shows how many are done and what comes next (click the bar for the whole list), and the
  picture shows the count and a slim bar under the branch's name. It shows how far along the work is if all goes as
  Claude expects: when a bug or a surprise turns up, Claude adds or changes steps, so the bar can move back a little.
- **Stop Claude**: while Claude works on a branch, its side panel has a **Stop Claude** button. Claude stops at once,
  the work done so far is kept on the branch, and the branch counts as unfinished: continue it, or start it over
  from another branch. While Claude continues it, the task shows under **In progress** in the task list ("Claude
  continuing", with why or which try, such as "after a usage limit" or "2nd try"); if that run ends unfinished it
  is back under **Didn't finish**, and when it finishes it is **Done**.
- **Long commands are handed over**: Claude doesn't start a long test suite, benchmark or end-to-end run in the
  background and wait for it. It commits its work and ends its turn with a `RUN-AFTER: <command>` line; Branch Space
  then runs that command in the branch's folder (same environment as Claude's own commands), as a step in the branch
  panel's console with its live output and **Stop Claude** to end it, and resumes Claude's conversation with the exit
  code, the last 50 lines of output and the path of the full log, so it can fix what it shows and finish. The branch
  keeps building (and isn't merged, notified or counted as done) until that turn ends; at most two per task. Commands
  that detach (`nohup`, `setsid`, `disown`, a trailing `&`) or wait in a `while`/`until` loop with `sleep` or `pgrep`
  are turned down by a hook, and timers and watchers (ScheduleWakeup, Cron, Monitor) are blocked. If Claude is still
  left waiting three minutes after its final message, with nothing running that would wake it, Branch Space ends it
  and marks the branch unfinished ("left waiting on a background command"), so it can be continued.
- **Clear merged branches**: when some branches have nothing that isn't in the default branch already, a
  **Clear merged (N)** button appears in the top bar. It lists them, here and on the remote (for example
  `origin/feature` on GitHub), and you tick which ones to remove; nothing is lost, since all their work is in the
  main line. A branch counts as merged when all of it is in the default branch here or on the remote, or when its PR
  was accepted and nothing was added to it since (this also catches PRs GitHub squashed into one commit). Branches
  here are ticked to start with; ones on the remote are not, because removing them there changes the project for
  everyone. Left out (and listed as "left alone"): branches Claude is busy with, ones with an open PR, ones open in a
  folder outside the app, and ones with nothing of their own yet. A branch on the remote is only removed if it hasn't
  changed there since it was last downloaded. **Undo** in the message afterwards brings them all back.
- **Branches on the remote** (for example `origin/feature`, the shared copy on GitHub) are shown separately from
  the branches here, in cyan. A remote branch with commits that aren't here gets its own **dashed line**; one that
  is just behind sits as a **dashed ring** on the commit it points at. Next to each branch here, a short note says
  how it compares with the remote (`same on origin`, `2 not on origin`, `origin has 1 newer`). Click a remote
  branch for details, or **drag its end-dot onto a branch here** to bring its changes in. Remote branches are
  never changed: you can't drop anything onto them, and nothing is pushed (except when you create a PR, send main or send a branch, below).
- **Create a PR…** (side panel; not in your [customised copy](#customise-branch-space) of Branch Space, which has
  **Suggest this to Branch Space** instead) proposes a branch's changes to the project on GitHub: it sends the branch there and
  opens a pull request into the default branch, with a title and description you can edit first. As soon as the
  dialog opens, Claude reads what the branch changes (its commits and the changes themselves) together with the task
  it was built from, and writes the title and description for the people who will look at the PR; until then (or if
  that fails) they are filled in from Claude's task and summary. If you have started editing by the time Claude is
  done, your text is kept and **Use Claude's version** swaps it in; **Write again** asks for a new version. If you aren't allowed to send branches to the project itself, the branch goes to your
  own copy (fork) of it on GitHub and the PR is opened from there. The side panel then shows the PR's link and
  whether it is still waiting, accepted or closed (GitHub is asked every two minutes, or press **Check now**). While
  a PR waits, the picture joins the branch to the branch it would go into with a flowing lavender dashed line and a
  **PR #N** badge (also for open PRs made directly on GitHub, when their branch is in the picture); click it for the
  branch's details. The line goes away once the PR is accepted or closed. If
  Claude adds more to the branch afterwards, **Send the newest changes** adds them to the same PR. When the app was
  started with `npm run self-host`, you can tick **Try this branch in the app until the PR is accepted**: the app
  restarts on that branch, and once the PR is accepted it brings the default branch up to date from GitHub and
  switches back to it by itself. Whenever a PR is accepted, also one accepted directly on GitHub (or made there
  rather than in the app), the main line here is brought up to date from GitHub at the next check, as long as that
  can't lose anything (it is only behind, has no unsaved changes and Claude isn't working on it). This needs the [GitHub CLI](https://cli.github.com) (`gh`), signed in with
  `gh auth login`, and a GitHub `origin`.
- **PRs & issues** (top bar, for projects on GitHub): shows how many PRs and issues are open on GitHub, all of
  them, not only the ones made here. Click it for **Waiting on GitHub**: PRs grouped by what each one is waiting for
  (approved and ready, waiting for review, changes asked for, checks failed, clashes, still a draft) and issues
  grouped by whether someone is working on them. A coloured bar on top of each list shows the mix at a glance, and
  a thin bar under each item shows how long it has been open compared with the oldest one. Click a title to open it
  on GitHub, or **Show branch** to find a PR's branch in the picture. Nothing is changed on GitHub; the list is
  checked every two minutes (or press **Check now**). Needs the GitHub CLI (`gh`), signed in.
  Press **Make a task** under an issue to put it on the task list: the issue's text and latest comments become the
  task's description (you can edit it before adding), and the issue then shows its task's progress.
- **Claude usage** (top bar): how much of your Claude plan's usage limits is used, for the next few hours (the
  5-hour allowance) and for the week, with a small bar for each. It turns yellow when a limit is getting close and
  red once one is used up, and then says when Claude can work again. Click it to see when each one starts over.
  It is updated every time Claude works (in any open project) and remembered when the app restarts; the limits are
  for your whole Claude account, so work done elsewhere counts too. Not shown when Claude uses an API key.
  Some plans also have **limits for one model only** (for example a weekly limit for Fable). These are listed by
  name (*This week, Fable model*). When only such a limit is used up, the button stays yellow and says so, for
  example *Fable's limit is used up until 18:00 · other models can still work*, instead of *Claude limit reached*.
  The model pickers (a task's model, the New task window, Settings → Claude models and **Continue with another
  model…**) mark that model as *used up until 18:00* but still let you pick it. Claude doesn't suggest it for tasks
  (when planning or for one task) until it starts over, and a task Claude had suggested it for starts on the next
  best model it may use; a model you picked yourself is never changed (autopilot waits for its limit to reset, as
  usual). Branch Space only knows what Claude reported after its last run with that model, so older figures say
  *as of 2 h ago*, and a limit whose reset time has passed counts as available again. For the always-current
  picture, type `/usage` in Claude Code.
- **Review this work** (side panel, **◇ Review this work**): goes through what a branch changed, from the big
  picture down to the code, in five steps: (1) **What was asked**: the task Claude was given and what counts as done
  (points under a "Done when" or "Acceptance criteria" heading, or a checklist), and whether Claude said it isn't
  finished; for a branch without a task, what its saved steps say. (2) **Evidence**: the claims Claude wrote down as it
  worked, each with what counts as done and its evidence (tests, commands, tables, pictures, GIFs), marked **Claude
  says** or **Branch Space checked**; when Claude finishes, Branch Space runs the tests the work added or changed on the
  old code and the new (failing before and passing now is the strongest proof) and reruns Claude's commands, by itself
  in the background (**Check again** reruns it; for PRs from other people only when asked), in fresh copies got ready
  like the branch's own (the other projects' chosen branches, relative path dependencies such as `../lib` pointed where
  they lead, Node packages installed with the lock file's package manager). Done-conditions
  with no evidence show as gaps, changed files no claim accounts for as unexplained changes (see `docs/evidence.md`).
  New PRs get the evidence as a comment. (3) **What
  changed in the design**: one or two plain sentences (such as "Touches 2 workflows and 3 parts of the app"), the
  workflows and parts named (each opens on the map), and **Show on the map**, which opens Code Space already comparing
  the work. (4) **Where to look closely**: at most five spots, each with one sentence on why: a description that may
  be out of date (the code changed a lot but its description didn't), one reworded although the code didn't change,
  new code with no description, or unchanged code that **may be affected** because it uses what changed. Clicking one
  opens Code Space comparing the work and zoomed in on it. Steps 3 and 4 keep their full lists (every file, class and
  function) behind **Show everything**. While Code Space shows, the review waits hidden: **← Back to the review**
  returns to the same place. (5) **The changes**: every changed file. Click any
  file, class or function to open a window with its changed lines (taken out in red, put in in green; **Whole file**
  shows all of the file's changes), or, for code that may be affected, its code. Worked out from the changes and
  Code Space's map (no Claude needed, so it is quick); unusual code can be missed.
- **Code Space** (side panel, **✦ View in Code Space**): the camera glides sideways into a second space that
  shows a branch's whole code the way the main view shows branches. The parts of the project are glowing clouds,
  files are bodies inside them and lines show which files use which; zoom in on a file and its classes and
  functions appear around it. The same file is in the same place on every branch, so switching branches (the
  picker at the top) doesn't reshuffle anything. Search (`/`) flies to a name, a path or a word from a description.
  Click anything to read what it is for (and whether Claude wrote that, it came from a comment, or it may be out of
  date), what it uses and what uses it, and its code. **← Branch Space** goes back. See `docs/code-space.md`.
  **Show what changed** (on for any branch but the main line) colours what the branch changed since it started:
  new code glows green, changed amber, code taken out shows as a red outline, and everything else turns grey and
  fades; unchanged code that uses what changed gets a dashed ring (**may be affected**), and the spots the review
  lists under “Where to look closely” get a white **!** (with a count on each part of the project). A small key in
  the corner says what each mark means. It starts zoomed out to the parts of the project; files, then classes and
  functions, appear as you zoom in. **Start the walk** at the bottom goes through the change stop by stop with
  **Next** and **Previous** (or the arrow keys), each stop with one line of explanation: the workflows it touches,
  the parts of the project, then the spots worth a close look. A box on the
  left counts and lists the changes and has **Review step by step** (the review view above), and a changed
  function's panel shows exactly which lines changed. A PR's review window has **See it in Code Space** to look at a PR the same way.
  **New task here** in a panel starts a task about that piece of code, from the branch on show. In a project with descriptions, Claude starts
  every task with a short summary of the project from them (and of the piece of code the task is about), so it
  needn't look around as much (untick the summary in the New task form to start without it). A project with no descriptions yet gets **Describe this
  project**: Claude writes them on the branch `code-space/describe`, for the parts you pick.
- **Review a PR**: press **Review** on a PR in *Waiting on GitHub*, or in a branch's PR section in the side panel.
  The review window has three tabs:
  - **Step by step**: the review view of the PR (the five steps described under *Review this work*; also for PRs
    from other people's copies of the project), where step 1 is the PR's description. For a PR that was already
    accepted, it compares with the main line as it was just before.
  - **Claude's review**: press **Ask Claude to review** and Claude reads the PR's code, and the parts of the project
    it touches, and tells you in plain words what it does, how it fits the way the project is built, which parts it
    changes, what to watch out for (serious, worth a look, minor), questions worth asking, and whether it looks
    ready. Claude only reads; nothing is posted. If the PR changes afterwards, it says so and offers to review again.
  - **What people said**: the PR's description, comments, reviews (approved / asked for changes) and comments on
    single lines, oldest first.

  Underneath is a box for your own comment. **Add to comment** on one of Claude's points, **Ask** on a question, or
  **Comment on this** in the window with a file's or function's changes puts it in the box; **Use Claude's draft comment** fills in a comment Claude
  wrote for the PR's author. Then **Post comment**, **✓ Approve** or **Ask for changes**. Each asks “are you
  sure?” first, because everyone who can see the PR sees it. (GitHub doesn't let you approve your own PR, so those
  buttons are off for yours.) Needs the GitHub CLI (`gh`), signed in.
- **Accept a PR**: the yellow **Accept** button, in the review window and next to **Review** in *Waiting on GitHub*,
  puts the PR's changes into the branch it was made for, on GitHub, after an “are you sure?”. It uses a merge commit,
  or squashes/rebases if the project on GitHub only allows that, and keeps the PR's branch. If GitHub says no (it
  clashes, it's a draft, the project's rules need an approval or passing checks first), the reason is shown.
- **Projects on GitHub merge there.** When the project's `origin` is on GitHub, the side panel puts **Create a PR…**
  first, and dropping a branch onto the default branch asks before merging here: *Create a PR instead?* (or, if the
  branch already has a PR, points to it). Merging the same branch both here and on GitHub leaves the default branch
  here out of step with GitHub's, so it can no longer catch up by itself. You can still **Merge here anyway**, and
  tick *Don't ask again* for that project (the side panel has **Ask me again** to undo it). Merges between other
  branches, and bringing in branches from the remote, are never questioned.
- **Send main to GitHub**: merging branches into the main line here puts it ahead of its copy on GitHub (or
  whatever `origin` is). When that happens a **Send main to GitHub (N new)** button appears in the top bar (and in
  the main line's side panel). It is a normal push that never overwrites anything: if GitHub has newer changes, it
  says so and downloads them so you can drag `origin/main` onto `main` first; if main is protected on GitHub, it
  tells you to go through a PR instead. Nothing is sent unless you press the button.
- **Send this branch to GitHub**: a branch's side panel has a quieter **Copy on GitHub** part, under the ways into
  the main line, that sends just that branch there as a branch of its own, without a PR and without putting it into
  main: to keep a copy, carry on from another computer or show someone. Once it is there, the same place offers
  **Send N new commits to GitHub** when the branch gets more work. It is the same normal push as for main, so nothing
  there is overwritten. Before offering it, the panel asks GitHub what it has of the branch right now (it may have been
  sent from another computer), and says who will be able to see it there: on a public project, anyone. It isn't
  offered while Claude works on the branch, once its work is in main, or while an open PR carries the branch (**Send
  the newest changes** does that).
- **Move "Your project folder"**: the pin labelled "Your project folder · <branch>" marks what your project folder
  has open. Drag it onto another commit dot to open that point in the folder instead. If a branch ends exactly there, the folder goes onto that branch (the main
  line first); otherwise it shows that point on no branch. A message with **Undo** puts it back. Files with changes
  you haven't committed stop the move (so nothing is carried along by surprise): a window lists them (click one to
  see its changes) and offers **Keep them on a new branch and move** (they are committed on a new branch such as
  `saved/2026-12-13`, made where the folder was), **Discard changes and move** (after asking, since the edits are gone
  for good) or **Cancel**; new files you never committed are left alone. A chat command that needs the folder on
  another branch offers the same window on its card. New files that the other point would overwrite also stop the
  move; branches open in another folder (e.g. where Claude is working) are skipped.
- **Projects this one uses**: in Settings → Project (**Change…**), tick other projects (from the start screen's list) that this one
  uses, e.g. a library in a folder next to it. Every task then uses the **main line** of each, so nothing needs
  choosing for the usual case: tasks from the new-task and new-branch forms, from a chat, an idea or an issue alike.
  The forms let you pick another version instead: an existing branch, or **a new branch** made from one you pick,
  for tasks that change that project too (it gets the same name as the task's branch when Claude starts), or say the
  task **doesn't use it** (Claude then gets no copy of it). Each task gets **its own copy**
  of the other project on that branch (a separate folder), so your own folder of it is never switched to another
  branch and tasks running side by side don't get in each other's way. Claude is told where the copy is. Python
  finds it first (`PYTHONPATH`), so an installed package loads the copy; for a Node link (`npm link`, `file:`), a Go
  `replace` or `use` line or a Cargo path dependency, Claude is told how to point its own commands at the copy without
  changing the shared installation. When Claude is done, anything it left there
  is saved on that branch and the copy is removed. The branch's side panel then lists under **Uses** which branch of
  each project the work used and at which version, e.g. `mujoco-cyclist: main`, and says when that branch has
  **new commits since**, is **in the other project's main line now**, or was **removed**. A small chip beside the
  branch's name in the picture, in that project's colour, e.g. `⇄ mujoco-cyclist: fix-saddle-search`, shows only while
  there is something to act on: the branch of the other project isn't in that project's main line yet (work spread
  over both projects, which has to go in together), or something needs a look (it moved on, was removed or can't be
  found, Claude left unsaved changes there, or Claude's commands touched its own folder; such a chip is amber, `⚠ …`).
  Its hover text says what happened. Once the branch here is in this project's main line and the other one is merged
  too (or was that project's main line), the chip goes. Using the main line, as most tasks do, gets no chip. Several
  chips on one branch fold into one, `⇄ 3 linked branches`, when there isn't room (sooner on a phone). **Click a chip**
  to look at that project, or at the branch of it the work used, in a new tab (Branch Space opens the project first if
  it isn't open), or to say the branch **doesn't use** that project after all, which takes the chip away; **Settings →
  Project → Show chips for other projects' branches** turns them off. A run's tags (on its card, its Console tab and
  in a version's runs menu), `used mujoco-cyclist · fix-saddle-search`, add `in mujoco-cyclist's main now` or
  `branch removed` when a branch here that used the same branch says so. Merging such a branch into the main line warns you if its
  branch of the other project isn't in that project's main line yet, so the two don't get out of step.
  The other way round, a branch Claude made in the other project for a task here says so on that project's own page:
  a chip beside its name, `made for bike-fit: fix-saddle-height` (clicking it offers to look at that branch in
  bike-fit), and under **Made for** in its side panel the branch and task it was made
  for, a reminder that the two go in together (a warning once bike-fit's branch is in and this one isn't yet), and
  **Look at fix-saddle-height in bike-fit**. Merging it into that project's main line warns you while the branch it
  was made for isn't in its own project's main line yet. The mark is kept in that project's git settings, with the
  branch, so it goes when the branch is removed. So that the link also travels when the branch is pushed, every
  commit made there for the task ends with a **Branch Space tags** line, `Branch-Space-Tags: made-for=bike-fit:fix-saddle-height`
  (Claude is told to add it; the commit Branch Space makes itself for changes Claude left unsaved has it too). Someone
  who pulls the branch sees it in the history, and their Branch Space shows the same chip, finding bike-fit among
  their own projects by name. A PR's description says the same on the line after "Made with Branch Space":
  `Branch Space tags: made-for=bike-fit:fix-saddle-height`, plus `uses=mujoco-cyclist:fix-saddle-height` for a PR
  whose work needs a branch of another project that isn't its main line. These lines name the project and its
  branches where others may see them (the other project's history, GitHub); **Settings → Project → Branch Space tags**
  turns them off for a project (the link is still remembered on this computer). When two projects on this computer
  have the name a tag gives, the one that uses this project is taken; if that doesn't settle it, the branch's panel
  says it can't tell which. Once both branches are in their main lines, the "made for" chip leaves the picture (the
  side panel still says what the branch was made for). Should Claude switch a copy onto the other project's main line
  anyway, what it did there is moved to a new branch and the main line is put back where it was.
- **How the code runs** (Python environments): in Settings → Project, **How the code runs** (**Change…**) says which environment
  the project's code uses: **uv**, **pixi**, **Poetry**, **a conda environment** (by name), **a virtual environment
  folder** (venv), or **none / don't know**. It starts with a guess from the project's files (`uv.lock`, `pixi.toml` or
  `pixi.lock`, `poetry.lock`, the name in `environment.yml`, a `.venv` folder), which Claude goes by until you save
  something else, and says whether a conda environment or venv was found on this computer. Claude is then told
  exactly how to run things: with uv, pixi or Poetry it uses `uv run …`, `pixi run …` or `poetry run …` in the task's
  own folder, which builds that folder's own environment from the branch's lock file (quick, thanks to the tools'
  shared caches); with a conda environment or a venv, that environment's programs come first for Claude's commands,
  so `python` is the right one. **Your own environments are never changed**: when a task needs a new package, Claude
  adds it to the project's own list of dependencies (pyproject.toml, uv.lock, pixi.toml, poetry.lock,
  environment.yml or requirements.txt) so it is part of the branch. With uv, pixi or Poetry it then just uses the
  tool there; with a conda environment or a venv (slow to rebuild) the branch gets one small overlay environment of
  its own on top of yours (`--system-site-packages`), kept in Branch Space's data folder for the project
  (`envs/<branch>`), not in the task's folder, with only the new packages installed into it. Everything that runs the
  branch's code afterwards uses it: the chat's commands and Console jobs on that branch, evidence checks of its new
  code and later tasks on it. Before such a run Branch Space compares the branch's dependency files (environment.yml,
  requirements*.txt, pyproject.toml) with the main line, and builds the overlay or installs what changed when it is
  missing or out of date, as a visible step in the run's output; if that fails, the run says so and goes on with
  your environment alone. A package only on conda can't go in (it is listed as not tried). The branch panel shows
  **Own packages** with the list and **Rebuild**; the overlay is removed once the branch is merged into the main line
  or removed, and a branch made from another starts without one. uv, pixi and Poetry need none of this. Everything
  else a task builds is removed with the task's folder, and its summary says which new packages the branch needs
  (and any version clash with your environment), so you can update your own after merging. An environment folder a tool
  builds itself (`.venv` for uv and Poetry, `.pixi` for pixi) is never brought along into a task's folder, even if
  it is on the bring-along list, so the tool can't install into yours through it. The branch chat goes by the same
  setting: Claude there is told how the project runs (so it asks to run, say, `uv run python script.py`), and the
  scripts you approve in the chat run with the same environment as a task's, so they behave as they would in a task
  (in the main line's own folder, Poetry keeps using your own environment). When a task also uses another
  project, Claude is told how that project runs too (set in that project's own menu, or guessed from its files), so
  it can run that project's own tests in its copy; `PYTHONPATH` still puts the task's copies first, also inside
  these environments. Editable installs of another project (`pip install -e`) are also looked for in the project's
  conda environment, venv, pixi or Poetry environment wherever it is, and path dependencies in `pyproject.toml` or
  `pixi.toml` (`lib = { path = "../lib" }`) get instructions for building the task's environment with the copy.
  **Other languages** have no setting to pick, but Branch Space finds their toolchains from the project's files (in its
  top folder and one folder down, such as a `web/` frontend beside Python code): **Node** (`package.json`, with npm,
  pnpm, Yarn or Bun from the lock file or `packageManager`), **Rust** (`Cargo.toml`), **Go** (`go.mod`) and **C/C++**
  (`CMakeLists.txt`, with vcpkg or Conan when their files are there). The window lists what it found, and Claude's
  tasks, the branch chat and files made for you are told the commands to use (`npm run test`, `cargo test`,
  `go test ./...`, `cmake -S . -B build && cmake --build build` and `ctest`), how a new package goes into the branch's
  own dependency list (`npm install <package>` / `pnpm add` / `yarn add` / `bun add`, `cargo add`, `go get` and
  `go mod tidy`, `FetchContent` or vcpkg.json / the conanfile), never to install anything globally (`npm install -g`,
  `cargo install`, `go install`, `sudo apt install`, `make install`, …), and to name the new packages in the summary,
  so the branch panel's package list and the merge warning work for them as for Python. Other toolchains (a plain
  Makefile, Maven, Gradle, …) aren't recognised yet: Claude works out from the project's files how to run them. Tasks run
  in a copy of the branch, as do the chat's commands, Console jobs and terminals on a branch other than the main line;
  a copy has no installed packages or build folders unless you bring them along. **Node** is the exception: in a branch's copy with a `package.json` and a lock
  file, the packages are installed from that branch's lock file before a command, Console job or terminal starts, as a
  visible step in its output (`npm ci` for `package-lock.json` or `npm-shrinkwrap.json`, `pnpm install
  --frozen-lockfile`, `yarn install --frozen-lockfile` or `--immutable` for Yarn 2+, `bun install --frozen-lockfile`;
  `packageManager` in `package.json` picks when there are several lock files). It is done again only when the lock
  file changed (or the last install failed); a `node_modules` made some other way in the copy is left alone, and the
  main line's own folder never gets one. If the package manager isn't on `PATH`, the output says so and the command
  runs anyway. Like `.venv`, your own `node_modules` is then never brought along into branch copies (tasks' folders
  included, where Claude is told to run the install itself), even if it is on the bring-along list, so nothing
  installs into yours; Settings says so beside it. Without a lock file nothing is installed and a shared
  `node_modules` is still your own: installing into it from a copy changes it. The same goes for the copies of *other*
  projects' branches a command, Console job or terminal runs against (see **Other projects**): a Node one with a lock
  file gets its packages installed from its own lock file first, as a step in the output naming whose copy it is
  ("installing the packages of lib's branch feature/x with `npm ci`…"), and that project's own `node_modules` is no
  longer brought along into it; evidence checks and one-off files do the same. The rest of its bring-along list still
  goes in. Those copies are made one per commit, so when the branch gets a new commit whose lock file is the same as
  that of an earlier copy Branch Space installed, the earlier copy's `node_modules` is hard-linked into the new one
  instead ("reused the packages of lib's branch feature/x from the copy at commit abc1234 (same package-lock.json)…"):
  a moment instead of a full install, almost no extra disk space, and the earlier copy keeps working. Tools' caches
  (`node_modules/.cache`) aren't shared, and workspaces, Yarn Plug'n'Play and file systems without hard links install
  as before.
- **Environment variables**: the same window lists **Variables for the project's commands**, `NAME = value` rows
  (for example `CUDA_VISIBLE_DEVICES = 1` or `WANDB_API_KEY = …`), kept in Branch Space's own data folder for the
  project (`variables.json`, readable only by you), never in the project's files. Everything Branch Space starts for
  the project gets them: tasks, the chat's commands, Console and queued jobs, files Claude makes and evidence checks.
  They come after the environment's own settings, so your values win; `PATH` and `PYTHONPATH` folders go in front of
  the usual ones but after the chosen environment's own, so it keeps working (every other variable, other folder lists
  such as `NODE_PATH`, `LD_LIBRARY_PATH` or `CMAKE_PREFIX_PATH` too, is set to exactly what you type, and `$NAME` in a
  value isn't filled in); and what Claude itself reads
  (`ANTHROPIC_…`, `CLAUDE_…`) reaches your commands but never Claude, so it can't change which account Claude uses.
  With a `.env` file in the project folder, **Also use the .env file** (off unless ticked) adds its variables too
  (yours win). A variable marked **Secret** (names with KEY, TOKEN, SECRET or PASSWORD start out secret) shows as dots
  (**Show** fetches it), Claude is only told that it is set, never its value, and Branch Space shows it as dots where a
  command's or job's output prints it (not in what Claude's own tasks run). Approval cards, the Console's **New job**
  and **Edit and run again…** can add or change **variables for this job only** (kept with the job, so running it again
  uses them again), and every command card and Console job shows **Runs in: conda environment "fit" · 3 variables**,
  which opens to list them. Claude can set such variables itself when it suggests a command or job
  (`env="CUDA_VISIBLE_DEVICES="` on its block, instead of writing them in front of the command): they show as an
  **Environment** line of their own right under the command on the card, before you approve it (you can change them
  there) and after, and on the job in the Console; one that replaces the project's own value of that name says so. A
  command Claude set variables for is asked about every time, even if you chose **Always allow** for it.
- **Run dependencies**: when this project uses another open project straight from that project's own folder, each
  command card, Console job and task says which version of it runs, which ecosystem it comes through (**Python**,
  **Node**, **Go** or **Cargo**; how it was found in the hover text), and **Change** picks one: **lib's own folder, as
  installed (no switch)** (the default), a branch of it (run from a copy Branch Space keeps, so lib's folder is never
  switched), for that command only or for every command on the branch (the branch panel's **Other projects its
  commands use**). The copies (one per commit, removed after three days unused, never while a command runs with one)
  are shared by every ecosystem. A chosen branch is applied to that one command only, through its environment and
  files in Branch Space's own data folder (`dep-setups/`): nothing in the project, its branch's folder or lib changes,
  and two commands in the same folder with different choices never meet. What each ecosystem looks at and does:
  - **Python**: lib installed editable into the project's environment (`pip install -e ../lib`); the copy goes on
    `PYTHONPATH`, after this project's own code.
  - **Node**: `node_modules/lib` linked to lib's folder (`npm link`, or how npm installs `"lib": "file:../lib"`), or
    such a `file:`/`link:` dependency in `package.json`. A small preload in `NODE_OPTIONS` sends `require()` and
    `import` of `lib` (and `lib/…`) to the copy; lib's own dependencies come from the copy's `node_modules`, installed
    from lib's lock file (see above), or, without a lock file, from lib's folder's `node_modules`, as with `npm link`. Tools that resolve packages themselves don't see it: Vite, Vitest, webpack, esbuild, Rollup,
    Parcel, Next.js, Jest, tsc, Bun and the like still load lib from `node_modules`, and the card warns when the
    command runs one (also through the `package.json` script it runs, such as `npm test`). A package whose
    `package.json` loads files git doesn't keep (`dist/`) needs a build step: the card and Claude say so, and whether
    the copy has the build brought along from lib's own folder (**Bring along**, made from what that folder has open)
    or none. With Yarn Plug'n'Play (`.pnp.cjs`) only lib's own folder is offered. `import` is redirected on Node 20.6
    and later; on older Node only `require()` is, and the command says so.
  - **Go**: a `replace example.com/lib => ../lib` in `go.mod`, or a `use ../lib` in `go.work`. The command gets a
    private copy of `go.mod` with that replace pointed at the copy (`GOFLAGS=-modfile=…`, with `go.sum` next to it), or,
    when a `go.work` is used, a private copy of it (`GOWORK=…`). Commands that change the module file (`go get`, `go
    mod tidy`) then write the private copy. A module that vendors its dependencies (`vendor/`), or a `GOFLAGS` of your
    own with `-modfile`, gets only lib's own folder.
  - **Cargo**: a path dependency (`lib = { path = "../lib" }`) in `Cargo.toml`. The command gets a private cargo home
    (`CARGO_HOME`: links to everything in yours, plus your config and a `[patch]` pointing lib at the copy), a private
    lock file (`CARGO_RESOLVER_LOCKFILE_PATH`) and its own build folder for that choice (`CARGO_TARGET_DIR`), so
    `Cargo.toml`, `Cargo.lock` and `./target` are never touched and switching back and forth rebuilds nothing already
    built (the first build with a choice builds everything once, in that folder). A command that uses `./target/…`
    directly is warned. Needs a Cargo that can keep its lock file elsewhere (`resolver.lockfile-path`; Branch Space
    asks Cargo once), else only lib's own folder is offered, and why in the hover text.

  Where a branch can't be used for a project (the cases above), the picker offers only its own folder, says why, and a
  branch chosen before is refused with the reason rather than silently ignored. **Ignore lib** there instead makes
  this project leave lib out for every branch, whatever the ecosystem: no line on cards, nothing recorded, no "its
  folder is on another branch" warning, nothing told to Claude, and choices saved for it are cleared. **Not now** on
  the suggestion to link lib does the same. It only stops Branch Space tracking and switching lib: the project still
  loads it from lib's own folder as set up (Python imports it from the environment until you uninstall it there, e.g.
  `pip uninstall <its package>`; Node, Go and Cargo until you remove the link, `file:` dependency, replace, `use` line
  or path dependency). The branch panel then shows **Ignored: lib** with **Stop ignoring**, which tracks it again
  without linking the projects.
  Python's editable installs (of lib, and of this project itself, see below) are looked for in the environments the project's
  commands use, from its **How the code runs** setting or the guess: the conda environment or venv, uv's `.venv`,
  pixi's default environment (all of them when there is none) and Poetry's (its `.venv`, the one picked with
  `poetry env use`, else all it made), and for a branch's copy also the `.venv` or `.pixi` uv, Poetry or pixi made
  there; with no setting or guess, none (never the one Branch Space was started in). Node's, Go's and Cargo's links
  are read from the folder the command runs in (a branch's copy, relative paths also from the project folder; in a
  branch's copy relative path dependencies are pointed at the right folder even when lib isn't an open project, see
  **Paths in a branch's runs**). Other
  ecosystems aren't tracked yet, nor is something else copied into an environment (a C++ library from `cmake
  --install`, say).
- **Paths in a branch's runs**: a command or job on a branch runs in that branch's copy. Installs from the project
  folder made with `pip install -e` are redirected to the branch's copy automatically (only Python's: a program of the
  project installed from its folder another way, such as `npm link`, `cargo install --path .`, `go install` or `cmake
  --install`, still runs the project folder's build on every branch, without a warning, so run it through the branch's
  own files instead: `npx`, `cargo run`, `go run`, the build folder), and relative paths
  (`PYTHONPATH=src`, `python scripts/train.py`) resolve inside the branch's copy. Absolute paths into the project
  folder are not redirected and will use main's code: when a variable (the project's or the job's) or the command
  itself names the project folder or another branch's copy that way, its card in the chat and in the Console warns,
  naming the variable and the path and suggesting a relative one, and Claude is told too. Paths outside the project
  (data files elsewhere), into the environment's own folders and runs in the project folder itself never warn.
  Relative path dependencies (`[tool.uv.sources] lib = { path = "../lib" }`, Poetry's and pixi's, `path = "../lib"`
  in `Cargo.toml`, `replace … => ../lib` in `go.mod`, `use ../lib` in `go.work`) would lead somewhere else from a
  branch's copy, which lives in Branch Space's data folder rather than beside the project, so each command there gets
  them pointed where they lead from the project folder (or at the copy of lib's branch picked under **Run
  dependencies**), through the tool's own settings and files in `dep-setups/`, never by changing the copy's files or
  lock files: uv a private project folder that mirrors the copy (`UV_PROJECT`; Poetry and pixi the same through a
  small wrapper first on `PATH` that adds `--project` or `--manifest-path`), Cargo a `[patch]` in a private cargo home
  with a private lock file, Go a private `go.mod` or `go.work`. The command's output starts with a line saying so, and
  Claude is told. Where that can't be done (Poetry or pixi on Windows, a Cargo too old to keep its lock file elsewhere,
  a `GOFLAGS` of your own with `-modfile`) the card warns and says why.
- The side panel shows Claude's task, its live activity, its final summary and cost, and the commits and diffstat.
- **Ideas for next branches**: in the side panel, press **Suggest next branches** and Claude looks through the
  project on that branch (reading only, it changes nothing) and suggests a few features, fixes, tests or clean-ups,
  each with a short reason. **Build this…** opens the new-branch form already filled in with Claude's task and a
  branch name, so you can adjust it before starting. **×** removes an idea you don't want. Ideas are kept per
  branch until you use them or ask again.
- **Tasks** (bottom-left corner): a list of things you'd like built, each of which becomes its own new branch. It
  stays small (just a button) until you click it. Every task shows its number as a small faint "#166" next to its title
  (also in the task's details and above the task in its branch's panel), the same number you can use when talking about
  it in a chat ("change task 166"); numbers are never reused, so gaps are normal. In a chat Claude can also change a waiting task, or suggest removing one ("drop task 12"): removing shows a card with the task's number, title, the start of its description and Claude's reason, and the task goes only when you press **Remove task**; **Undo** on the card then puts it back exactly as it was (same number, description, linked issues, order and what built on it). A task Claude has started, is building or has finished is never removed this way, and a GitHub issue linked to a removed task stays as it is. **＋ New task** asks what should be done and which branch to start
  from (it starts from the main line, whatever is selected in the picture, but you can pick another branch there).
  When a task starts from any branch other than
  the main line, the form says so: merging the task later also brings in that branch's work that isn't in the main
  line yet. **Continue an existing branch instead**: the form's sentence reads *Claude builds it [on a new branch
  from ▾] [branch ▾]*; switch the first part to **right on** and Claude builds the task on that branch itself,
  committing there, with no new branch (the task list, its details and the chat's card then say *continues X*). The
  default is always a new branch; **right on** is greyed out (its hover text says why) for the main line, a branch
  already merged into it, and a branch Claude is working on right now. **Edit** on a waiting task and accepting a
  task Claude suggested offer the same choice. When such a task starts it checks again: while Claude (another task,
  a chat reply or a command) is busy on the branch it waits its turn and starts by itself afterwards; if the branch
  was merged into the main line meanwhile it is built on a new branch from the main line, with a note saying so; and
  if the branch's folder has uncommitted changes it doesn't start, and asks you to commit or discard them first. The
  branch is never removed or reset because of such a task: skipping it, a failure (the commits so far stay, and the
  note says so) or removing the task leaves the branch as it is, and *Start over from another branch* isn't offered
  there. Autopilot builds these tasks too, one at a time per branch, but keeps their work on their own branch (it
  isn't gathered on the autopilot branch). In a chat, Claude can do the same for the chat's own branch with a
  `Branch: this` line in the task it adds, for a direct follow-up to unmerged work there; on the main line or a merged
  branch the line is ignored and the card says so. Click a waiting task to **Build it now**, **✦ Plan and build** or **Remove task** (the New task form has
  the same choices: **Add and build now** and **Add, plan and build**). **Plan and build** is for building one task by
  hand, without **✦ Plan tasks** or autopilot: Claude first picks the model and reasoning level the task needs (a
  quick question to a small, fast model, Haiku, that only reads the task's description, so it uses hardly any
  allowance; the task shows *Picking a model…* for a few seconds), then
  builds it with them, while **Build it now** builds it at once with the model the task shows. If Claude can't pick
  one, the task is built with the Settings model and a note says so. It is only offered for a task that has no model yet: once
  it has one (picked by you, suggested by Claude while planning, or suggested in the chat), only **Build it now**
  shows, which builds it with that model. It isn't offered while **Let Claude choose a
  model for each task** is off in Settings either, nor in the New task form once you picked a model there; the ↑ ↓ arrows change the order
  by hand. **✦ Plan tasks** lets Claude look at the project (reading only), re-arrange the waiting tasks and suggest
  a model for each: what needs what first, what would clash if built side by side, and the most valuable, quick tasks
  first in case Claude reaches its usage limit. Each task then shows a short reason, and a task that needs another one
  is built on that task's branch once it is done. Pressing **▶ Autopilot…** asks which tasks it should build: all the
  waiting tasks (and any added later), or only the ones you tick (a ticked task that builds on another one brings
  that one along). While it runs, each waiting task has an **Autopilot: on / off** switch: flip it to leave a task
  out or add it, without stopping autopilot (a task another switched-on task builds on stays on, *needed by task #N*).
  Once you switch one off, tasks you add later start off too. **■ Stop autopilot** stops it. Autopilot first has Claude plan the tasks (and plans again
  whenever tasks were added since the last plan; if planning fails it keeps the list's order; on ticked tasks it plans
  only those, and for a single one only has Claude pick its model), then builds the
  waiting tasks by itself from the top of the list down, one, two or three at a time. It stops when the list is done, when the tasks left wait for one that didn't
  finish, or when Claude hits its usage limit (it then waits for the limit to reset and carries on with the
  interrupted task on that task's own branch, the same way as **Continue this task**). So that autopilot doesn't leave lots of
  separate branches off main that are hard to bring in together, it first makes **one new branch**
  (`autopilot/<date>`) from main, or from the branch you pick when starting autopilot, and each finished task is
  added to it. Tasks start from that branch, so they already have the earlier tasks' work. If a task's work clashes
  with what is there already, Claude sorts out the clash once on the task's branch and then adds it; if it still
  clashes, the task says so and you can drag its branch in by hand. When you are happy with the result, create one
  PR from the autopilot branch (it closes the GitHub issues of all the tasks in it). Starting autopilot again
  carries on with the same branch until its work is in main; then a fresh one is made. Untick **Put the finished
  work together on one new branch** to keep each task on its own branch instead. A task that didn't finish can be put back
  in the list to try again on a fresh branch. Autopilot carries on after the app restarts, and holds off while the
  app waits to update.
  **Each task's own Claude model**: the **New task** and **New branch** forms have a small **Model: as in Settings ·
  change** line. **change** lets you pick the model and reasoning level for that work only (the same choices as
  **Settings → Claude models**); left alone, it uses what Settings has for *Building branches*. When Claude plans
  the tasks (with **✦ Plan tasks** or autopilot), it also suggests a model and reasoning level for each waiting
  task you haven't chosen one for, with a short reason (say, *small text fix: a faster model is enough*); it never
  changes one you picked. Two settings under **Settings → Claude → Claude models** shape this.
  **Let Claude choose a model for each task** (on unless you switch it off): off, planning still puts the tasks in
  order with its reasons but suggests or changes no task's model, so tasks you picked none for use the model for
  *Building branches* (suggestions Claude made earlier are kept). **Models Claude may use** (every model ticked
  unless you untick some; greyed out while the switch is off): Claude only suggests the ticked models, for example
  untick Fable if it uses up your allowance too fast. A task Claude had put on a model you then untick gets a new,
  allowed suggestion the next time planning runs (autopilot plans again for it by itself). At least one model stays
  ticked. This only limits Claude's own choices: you can still pick any model for a task, and the task's model
  picker marks the unticked ones *Claude won't pick this*; the Settings models for each kind of work are not
  affected either. Every task in the list shows its model, and clicking a task shows where the choice came from
  with **change** to pick another (and, for a model you picked, **use Settings** to go back to the Settings
  model). To have Claude pick one task's model, use **✦ Plan and build** on a task without a model: Claude picks it
  with the same rules, choices and kind of short reason as planning, and if it doesn't work out the task keeps the
  Settings model with a short message saying so. The task's model is used again
  when it is continued, when Claude carries on after your answer to its question, and when it is put back in the
  list; **Continue with another model…** on a task that stopped part-way picks a new one and carries on with it in
  one step. Claude sorting out clashes always uses the Settings choice. Tasks added from a chat or from a GitHub issue
  start on the Settings choice until planning suggests otherwise. A branch's panel says which model built it, next
  to the cost.
  **Use leftover Claude allowance** (Settings, off until you switch it on): your Claude plan's 5-hour and weekly
  allowances start over at set times, and what is unused by then is lost. With this on, Branch Space watches them (as
  in the top bar's Claude usage button) and, when one starts over soon (within 30 minutes to 4 hours, you choose) with
  a good share of it still unused (10–70%, you choose), starts autopilot by itself on the waiting tasks of the projects
  you tick (none are ticked at first; a ticked project that isn't open is opened). It doesn't start when autopilot
  already runs, when there is no task it could start, when Claude's usage limit is reached, or when the other
  allowance is itself nearly used up. You can also limit it to certain hours, such as only between 22:00 and 07:00.
  Autopilot then follows that project's usual choices (all waiting tasks, how many at once, the one new branch,
  planning first) and never merges into the main line or sends anything to GitHub; Claude works without anyone
  watching. The task list (and the small Tasks button) says autopilot started because unused allowance was about to
  start over, with **■ Stop autopilot** right there; once stopped, it doesn't start again until that allowance has
  started over. Branch Space only knows what Claude reported the last time it worked, so use elsewhere since then
  isn't counted. Not available when Claude uses an API key (there is no allowance to follow then). The settings are
  kept for the whole app and survive restarts.
  **Claude may skip a task** instead of building it, when the description is too vague to know what is wanted, it
  can't be done as described (or at all), or the project already has it or something very close. It then changes
  nothing: the task moves to **Skipped by Claude** with Claude's reason, and its empty branch is removed. Click it to
  make the description clearer and **Put back in the list**, or remove it. A task planned to build on a skipped one
  starts from its own branch instead, and autopilot carries on with the rest. (Work started with **New branch** can be
  skipped too; its branch stays, and the side panel says why.) Conflict fixes and continued tasks are never skipped.
  **Claude may stop to ask you a question** when the answer really matters (the task can be read in clearly different
  ways, or needs a choice only you can make). It first does and saves the parts that don't depend on the answer; the
  task then shows under **Claude has a question** at the top of the list (the small Tasks button says so too), and the
  branch is marked unfinished. Meanwhile Claude goes on with other tasks: autopilot starts the next one, but not tasks
  planned to build on the asked-about one, and stays on until you answer. The question appears as a message from
  Claude in **the branch's chat**; clicking the task (or **Answer in the chat** in its branch's side panel) opens it
  there. When Claude can run the app, it may show screenshots with its question (for example two design options),
  which you can click to see bigger. You can talk the question over in the chat first ("what do you mean by option
  B?"): that never counts as your answer. Write your answer in the box under the question and press **Answer and
  carry on**, or press **Let Claude decide**. Claude carries on on the same branch, in the same conversation, from
  where it stopped, and is told what you talked about in the chat. Earlier questions and their answers stay readable
  in the chat (and the side panel). Work started with **New branch** can ask too. Conflict fixes never stop to ask.
- **Remove branch…** (bottom of the side panel) deletes a branch you don't want, for example one made by mistake.
  It asks first, and warns if the branch has changes that aren't in the default branch yet. Its chats and their
  commands go with it; its jobs in the Console are listed with a tick box each, none ticked, and only the ones you tick
  go too. Afterwards an **Undo** button appears for a few seconds (it brings back the branch and its chats, not removed
  jobs). The default branch, branches Claude is still working on, and branches open in
  a folder of your own can't be removed.
- **Roll a branch back**: click an older commit dot, then **Roll *branch* back to here…** (works for main too). It
  shows which later commits would be undone and which files change, then either takes those commits off the branch
  or keeps them and adds one new commit that puts the files back as they were. Once some of them have been sent to
  GitHub, only the second way is offered (the next download would otherwise bring them back). Nothing is sent
  anywhere, unsaved changes in a folder where the branch is open are never thrown away, and an **Undo** button
  appears afterwards. Not while Claude is working on or chatting about that branch.
- **Chat about a branch**: **Chat with Claude** in the top bar opens a chat on the left about the main line;
  **Chat with Claude about this work** in a branch's side panel opens it about that branch. Every branch has its own
  chat. For a branch Claude built, the chat carries on the very conversation in which Claude built it, so Claude
  remembers what it did and why; ask what it built, what is risky or how to try it out. (If that conversation
  can't be found any more, Claude is told the task and its summary instead.) While the chat is open it stays on its
  branch, whatever you click in the picture; switch with the **Branch** menu in the chat (earlier chats about other
  branches are kept there). Claude can read the branch and look things up on the web, but
  it changes nothing and no branch is made; you can't chat about a branch while Claude is still working on it. Each
  chat is remembered, also across restarts, until you press **New chat**. When you talk about something that could
  be built (a feature, a fix, a change), Claude offers to put it on the task list; say yes, or simply ask ("add a
  task for this"), and Claude writes it up as a short, self-contained task and puts it straight on the task list,
  starting from the branch the chat is about. The chat shows what was added.
- **Run scripts from the chat**: there are two kinds of run, and the only difference is where they run and how long
  they are kept. A **command** is for quick, simple things: say "run position_search.py" and Claude asks to run it: the
  chat shows the exact command with **Run now**, **Always allow this one** and **Skip**, and nothing runs until you
  choose. A **job** is for long or heavy runs (training, a benchmark): Claude suggests one when something looks heavy, or
  when you ask for a job; once approved it goes to the Console (see below) as "Job 3" and waits its turn in the
  project's queue (**Start now** on its card skips the queue). Anything can be either: ask for a command or a job and
  Claude uses that. Once approved, a command runs straight away on its card in the chat, called "Command 2": the card
  shows the command, then its live output (not folded
  away; colours and progress bars show as in a terminal, as each job runs in a terminal of its own behind the scenes),
  whether it is still running, finished OK or failed (with its exit code), and a **Stop** button. Pictures (PNG, JPG,
  SVG, GIF) it makes in the project show on its card, and web pages it makes open in the Console's window. Several jobs can
  run side by side, and the chat stays open meanwhile: you can keep talking, and with every message you send Claude is
  told each of the chat's jobs, how it stands and the end of its output (Claude isn't interrupted when a job finishes:
  ask it, for example "how did the tests go?"). Each job's whole output is saved with it, so Claude can read all of it
  when asked, for example to compare two runs. Jobs go in the project's queue: queued jobs (from every chat and the
  Console, where **+ New job** and **Edit and run again** offer **Add to queue** too) run one at a time, in the order
  you added them, each starting by itself when the one before it has ended, whether that went well or not, so you can
  line up five long runs and walk away. While one waits, the Console says its place ("Waiting: 2nd in line") with
  **Start now** (skip the queue) and **Remove from queue**. Commands are not part of the queue and never hold it up.
  Claude is told what waits in the queue with every message, so you can ask how far it is. Waiting jobs keep waiting
  across a restart of Branch Space.
  The queue can have several **slots** (Settings → Project → **Job slots**, 1 by default): lines that run side by
  side. Within a slot jobs still run one at a time, in order, and a job never starts before the earlier ones in its
  slot have ended, so put job B in the same slot as job A when B needs A's results, and an unrelated job in another
  slot to run beside them. A job's card in the chat shows the slots themselves, a row each with what runs and waits
  there ("Slot 1 — running “train”, 2 waiting", "Slot 3 — free", with a dot for each), and clicking a row adds the job
  to that slot; Claude may suggest one ("this needs Job 1's output, so slot 1"), which is marked, but your pick wins
  (in the Console you pick from a list, a free one picked for you). The computer's free memory, CPU and graphics card
  show beside the choice, since slots limit how many jobs run at once, not how much they use. A waiting job can be moved to another slot (**Move to slot…**), and
  when a slot frees up while jobs wait elsewhere, the Console offers to move the next one over; it never does so by
  itself. **Run again** on a job puts it back in the slot it ran in. The Console shows how each slot stands, with
  **Show the slots** for what runs and waits in each, and Claude is told the slots with every message (it names a
  waiting job as "slot 2, 1st waiting"). Once a command has finished, **Keep as a job** on its card makes it a job in the
  shared Console (see below), where it is kept and can be run again, also on another branch. When a branch is removed,
  its commands go with its chats (undo brings them back); its jobs are listed with a tick box each, none ticked, and
  only those you tick go. The output is tall, and you can drag its bottom
  edge to make it taller or shorter (double-click the edge for the usual height). **Stop** and the other buttons sit
  above the output, so they stay in one place however much it prints. When a running job waits for you to type
  something ("continue? y/n"), an answer box appears on its card with the question, ready to type in; at other times a
  small **Type to it** link opens the same box, in case a question goes unnoticed. If it is still waiting after about
  15 seconds, a notification tells you too (Settings → Notifications: "A command waits for your answer"), so a long
  job doesn't sit stuck while you are elsewhere. (On Linux, Branch Space asks the
  computer whether the job is really waiting to read what you type, so a progress bar that pauses doesn't bring up the
  box; elsewhere it guesses from a line left unfinished with nothing new for a moment.) Nothing you type to a job is
  ever kept in its saved output or shown to Claude. If it asks for a password (sudo, say), the box shows what you type
  as dots (a notification tells you it asks): the password goes only to that command. Commands
  with sudo are asked about every time. The main line's chat runs commands in the project folder itself; another
  branch's chat in a copy of that branch. **Always allow** remembers that exact command for the project; anything
  new, or anything more than running an existing script (such as code typed right into the command), is asked
  about every time. Claude is told to run only scripts that are already there, never to write new ones or change
  files first, and it still can't edit anything itself.
- **The Console**: one for the whole project, in a window of its own. The **Console** button at the top of the page,
  next to **Chat with Claude**, opens and closes it, and the Console can be open with the chat closed or the other way
  round. Like the other windows it can be moved, resized, folded away and made to fill the page, and it remembers where
  you put it; until then it sits beside the chat when the chat is open, so it doesn't cover it. Clicking a job's line in
  a chat, **Keep as a job**, a job asking for a password and a web page a job made all bring the window up on the
  right tab. On a phone or a narrow screen it fills the screen, with **Back to chat** to go back. A thin status line
  under its tabs, whatever tab is on show, says how loaded the computer is right now (`Memory 11.6/15.2 GB free · CPU
  2% · GPU 7.4/8 GB free, 8%`, each part in the warning colour when it runs low) and which Python environment the jobs
  run in, with **Change**; on a phone it is shorter, so the job stays in view. A job's own variables and what it ran
  in show with its command; the variables it got from the project's settings are folded under its output in **From the project** ("2 variables, 1 overridden · 1 other project it used"), where one the job set itself in place of the project's value is still listed, that value struck through and marked "overridden by this job" (point at it to see the job's value). It holds jobs from every branch and chat, each in a tab of its own, and several can run at once. A job gets there in
  three ways:
  - **Keep as a job** on a finished command's card in a chat: it becomes a job with its command, output and how it
    ended, and the card becomes one line, "Kept as Job 3 in the Console", that opens it when clicked. Once the job is
    closed the line says "(closed)", with **Open again**; once it is removed for good it says "(removed)". Point at the
    command on that line to read all of it, or click it to unfold it.
  - Ask Claude for a job (or let it suggest one for something heavy): once you approve it, it goes straight to a job of
    its own, waiting in the queue or started at once.
  - **+ New job**: type a command of your own (and a name for it, if you like) and pick the branch it runs on (the
    chat's branch by default). It runs straight away, without the approval step.
  - **Make a job from a command here** in a terminal's tab (see **A terminal of your own** below).

  Every run says which version of the code it ran on, in plain words: its branch, its version and whether the folder
  had unsaved changes when it started, for example "main, version abc1234" or "fix-parser, latest, plus unsaved
  changes". A job runs in its branch's folder (the project's folder for the main line). Once a job has finished,
  **Run again** runs the same command again on the latest version of its own branch; **Run again on…** picks another
  branch instead, typically the one where Claude built a fix, so you can check the fix with the same job; **Edit and
  run again…** lets you change the command (and the branch) first. These buttons, **Stop** and **Close tab** sit in
  the tab's top bar beside how the job stands, and **Expand** lets the job's output fill the Console (**Shrink** puts it
  back). Runs stay in the same tab as a history (**Run 1**,
  **Run 2**, …) that you can switch between, each showing its own branch and version; they run without the approval
  step, as you chose them yourself. While a job runs, its tab has the same answer box and **Stop** button as a card.

  **Log or Terminal**: every job, in its Console tab and on a command's card in the chat (and its **Bigger view**),
  has a small **Log | Terminal** switch. **Log** is the usual view: the whole run, readable from the start. **Terminal**
  shows the same running program as a live terminal screen, where what you type goes straight to it (arrows, Tab,
  Ctrl+C and all), so full-screen and interactive programs such as htop, vim, less or a debugger look and work as in a
  terminal of your own, and prompts that redraw or complete with Tab work too. Switching never restarts or interrupts
  the job, and you can switch at any time, also while it runs. In Terminal view the job's terminal takes the size of
  the view (programs redraw to fit); back in Log view, or once the view is closed, it goes back to its usual size so the
  log reads as before. A finished job can still be looked at in Terminal view, read-only, showing how its screen
  ended. Secret values stay hidden there too (the Terminal view shows the same output as the Log view), a password
  typed there is never shown or kept, and the answer box only comes up by itself for a password in Terminal view
  (**Type to it** still opens it). While a Terminal view of a job is open, you aren't notified that it waits for you.
  On a phone the terminal is smaller but works the same way. Jobs that run without a terminal (on Windows, or without
  Python 3) have no switch.

  **A terminal of your own**: **+ Terminal** beside the Console's tabs first asks which branch (the chat's branch, else
  the main line, is already picked, so Enter or **Open** goes straight on; **Cancel** or Escape closes it), then opens
  your usual shell (bash or zsh, from `$SHELL`; bash otherwise) as a tab of its own, labelled "Terminal · main", in the
  folder of that branch.
  It has exactly the environment a job there gets: the project's environment (a conda environment, say) and its
  variables, with secret values hidden in what it shows. Your own start-up file (`~/.bashrc`, `~/.zshrc`) still runs,
  for your prompt and aliases, but whatever it changes in the environment is put back afterwards, so commands typed
  there run as a job would run them. Pagers are off (`PAGER`, `GIT_PAGER` and `MANPAGER` are `cat`), so `git log` or
  `man` print and return instead of waiting for a key. A terminal never goes into the queue or a slot: it starts at
  once, beside whatever runs, shows its Terminal view (switch to Log at any time), has no **Run again**, and isn't
  counted as a job running (an update of the app doesn't wait for it, and the picture's run badges leave it out).
  **Close terminal** ends the shell and puts the tab under **Closed**; while something still runs in it, it asks first.
  Each terminal keeps the commands typed in it in a history of its own (your own history files are never touched), and
  **Make a job from a command here** lists them, newest first: picking one opens the usual **New job** form filled in
  with that command and the terminal's branch, where you can name it, pick a slot or start it like any job you type
  yourself. The terminal stays open. (Not on Windows, or without Python 3.)
  **Close tab** puts a finished job away under **Closed**, from where it can be opened again, so tabs don't pile up.
  **Remove** there deletes a closed tab and its saved output for good, after asking. Tick **Also delete files** to
  also clear away the files its runs made in the project: Branch Space notes the new files in the job's folder before
  and after each run, and which of them the job itself was seen writing (on Linux). Those are listed under **Made by
  this job** and start ticked; other new files that showed up meanwhile (perhaps yours, Claude's or another job's) are
  under **Appeared while it ran**, unticked. Files that were there before, are part of the project's saved versions, or
  changed after the run are never offered. The ticked files go to your computer's bin (the Recycle Bin on Windows), so
  you can take them back; disk space is freed only when you empty the bin. Nothing is deleted while a job or Claude works in that folder, and
  **Remove all** and the automatic clearing of old closed tabs never delete files. (Tabs with files Claude made for you stay
  until you remove each one yourself: see **Have Claude make you a file** below.)
  Drag a tab left or right to put the tabs in the order you like (a bar shows where it will land, and the row slides when
  you reach its end), press **Ctrl+Shift+Left** or **Right** on a tab, or, on a touch screen, press and hold a tab for
  **Move left** and **Move right**. The order is kept with the project, the same in every browser; new tabs and ones
  opened again go at the end. It only changes how the row looks, not the order queued commands run in.
  **Split** shows two tabs at the same time, **Side by side** or **Top and bottom**, with one row of tabs for both. The
  half you last clicked or typed in is the active one (its edge is lit, and its tab is marked clearest): tabs you click,
  **+ New job**, **Closed** and links from a chat open there, and the other half stays as it is. Drag the divider, or
  pick it and use the arrow keys, to make a half bigger (double-click it to make them the same size); **Expand** fills
  only its own half. **Unsplit** (in the same menu) goes back to one view with the active half's tab, and so does
  closing one of the two tabs, with the other. The split is remembered in your browser for each project. While the
  Console is too narrow for side by side it shows top and bottom, and on a phone or a narrow page only the active half,
  until there is room again.
  Claude in any chat is told the Console's jobs with each message (how each stands, the branch and version it ran on,
  the end of its output) and can read the whole saved output of every run, earlier runs in a tab's history too, so
  you can ask it, for example, to compare the run before a fix with the run after it. (Re-running on an old version
  isn't offered: the saved output of earlier runs is there to compare with.)

  **New chat** leaves the old chat's jobs running with it under **Earlier chats**, which marks chats where a job still
  runs ("1 running"). Commands, jobs and job requests still waiting for your OK keep waiting there: open that chat
  again and they say "Asked in an earlier session", and you can still run, change or skip them (Claude hears how it
  went only then); removing such a chat asks first ("A program is still running in this chat. Stop it and remove the
  chat?"). While jobs run in the Console, the top bar's button says so (**Console · 2 running**). Merging into a branch
  while a job runs there, in a chat or the Console, asks first ("Merge anyway, or wait until it finishes?"). The steps
  Claude takes while building a branch belong to no chat: they show under **Claude's steps** in the branch's side
  panel, in a colour of their own; its real commands (tests, installs) show in full with their output folded under
  "show output", and runs of reading files and searching fold into one quiet line such as "looked at 12 files".
- **Have Claude make you a file**: ask in a chat for a PowerPoint deck, a report, a spreadsheet or a chart ("make me a
  five-slide deck about these results") and Claude puts a card in the chat that says what it would make. Nothing
  happens until you press **Start**; **No thanks** makes nothing. This is for one-off files to hand to you; anything that
  should become part of the project is still a task.
  - You approve the request once, not each step: Claude then works by itself, writing files and running commands on this
    computer as it does when it builds a branch, with the same Claude account, the model chosen for **Building branches**
    and the same usage limits. It works in a scratch folder of its own with a separate copy of the project (as it is
    on the chat's branch), so no branch is made, there is nothing to merge, and changes to that copy never come back. (The
    copy guards against accidents; it doesn't lock Claude in.) Like a branch's copy, it uses the other projects' branches
    chosen for that branch, and its relative path dependencies (`../lib` in `Cargo.toml`, `go.mod`, `go.work`, or
    `pyproject.toml` for uv, Poetry and pixi) are pointed where they lead from the project folder. Claude is told not to install software on the computer: helper
    packages go in the scratch folder, which is cleared afterwards, and if something essential is missing it says what.
  - Claude checks its work before it hands it over: it turns the result into pictures where it can (with LibreOffice, say),
    looks at them, fixes what is wrong and looks again, a few times at most. The card says what still isn't right, and when
    it couldn't see how the result looks (because a program for that is missing) it says that instead.
  - The card shows what Claude is doing, with **Stop**. When it is done the result comes first: the files, each with **Open**
    (with its usual program) and **Show in folder**, and pictures of the slides or pages; then Claude's short summary, with
    what it did folded away. On another device than the computer Branch Space runs on there is also **Download**. A run that
    failed, was stopped, ran into the usage limit or was cut off by a restart says so, and **Try again** carries on from
    what Claude had.
  - When the files are ready, or didn't work out, Claude writes a short note about it in the chat by itself, marked **When the
    files were ready**, so you needn't ask. If Claude is just replying to something else there, the note comes after that. There is
    none when you stopped it yourself, when the usage limit is used up, or for a change you asked for in the Console.
  - **Ask for a change** on the card, or just ask in the chat. Either way you can send pictures or files along (a logo,
    a corrected table). Each change is a new run (**Run 1**, **Run 2**, …) that goes on
    with Claude's earlier conversation and a copy of the latest finished files, or of an earlier run's ("go back to run 2 and
    only change the title"). Every run keeps its own files; a later one never changes them.
  - **Move to Console** (or ask for it there) gives it a tab where all its later runs go too, with **Ask for a change** in
    place of the run-again buttons. Unlike commands, these tabs are never cleared by themselves, nor are their runs, and
    when their chat is removed they move to the Console's **Closed** tabs.
  - The files are in Branch Space's own folder for the project, outside the code (**Settings → Project → Disk use** counts
    them). **Remove…** on the card, or **Remove** on a closed tab, offers to move them to your computer's bin; those you
    don't pick stay on the computer.
- **Run a command once some work has finished**: say "when the render is done, turn the computer off", "when this
  branch's work is finished, push it" or "when everything is done, send me an email". Claude puts a card in the chat
  with the exact command and what it waits for: Claude's task on the branch, the command run from the chat, the job
  asked for in the chat (however long it waits in the queue first), or everything in every open project (after a quiet
  minute). Press **Yes, run it then** once; Branch Space then runs
  exactly that command by itself when the time comes, without Claude and with nobody needed at the computer. It
  can be cancelled until then, it keeps waiting if the app restarts, and if the work is stopped instead of finishing
  (or, when asked, didn't go well) it isn't run.
- **Attach pictures and files**: the **New task** form, the chat and the **Ask for a change** box have an **📎 Attach** button; you can also
  paste a screenshot or drop files onto the text box. Claude opens them (pictures and PDFs too) as part of the
  request: a task's files go to the Claude that builds it, and a task Claude adds from a chat takes the chat's files
  along. Files are kept in Branch Space's own folder for the project, not in the project, so they are never
  committed unless you ask Claude to add one (up to 10 files of 20 MB each).
- **Notifications** (Settings → **Notifications**), so you don't have to keep the tab in view. Tick what to be told
  about: Claude has a question, a task finished, a task didn't finish (failed, interrupted or skipped), autopilot
  stopped (the list is done, the tasks left wait on one that didn't finish, or something went wrong) or started by
  itself to use leftover Claude allowance, and Claude's
  usage limit is used up (and again when Claude can work again). Questions, autopilot and the usage limit are ticked
  at first. They cover every open project, and each event is told once.
  - **Browser notifications**: switch them on and allow them when the browser asks. They come while any Branch
    Space tab is open, even in the background; clicking one brings the tab forward and opens the right place (the
    branch's chat for a question, the branch for a finished task, the task list for autopilot).
  - **Phone alerts**: sent by Branch Space itself, so they come even with no tab open. Enter an
    [ntfy.sh](https://ntfy.sh) topic address (subscribe to it in the ntfy app) or another push service that takes a
    plain-text message, and press **Send a test**. Each alert is one short line (project, task title, what happened),
    never code or file contents.

## Jobs and the queue

Claude can ask to run something in two ways, and you approve each on its card in the chat:

- A **command** is for quick things (run the tests, run a short script). **Run now** runs it straight away on its
  card, beside anything else running; its output stays in the chat. Once it has finished, **Keep as a job** keeps it
  in the Console.
- A **job** is for long or heavy runs (training, a benchmark). Approved, it goes to the **Console**, where it is kept
  and can be run again later, also on another branch, and into the project's **queue**, where it waits its turn and
  starts by itself once the queued jobs before it have ended, so heavy runs don't all start at once. **Start now**
  skips the queue and starts it right away, beside whatever runs.

The queue has one **slot** at first: jobs run one at a time, in the order they were added. With more slots (Settings
→ Project → **Job slots**) that many lines run side by side; within a slot jobs still run one after another, so put a
job in the same slot as one whose results it needs, and an unrelated one in another slot. With several slots, a job's
card shows each slot with what runs and waits there, and a click on a slot adds the job to it. **+ New slot** there
adds it to a temporary extra slot instead (with 3 slots, slot 4), which starts it right away and works like the others
until nothing runs or waits in it, then goes away; if you find yourself adding one often, raise the number of slots
in Settings. **Pause the queue** holds every slot until you resume it (running jobs go on). Each card says which branch's code it runs on ("Runs on
main"), which you can change before it runs; skipping a card (**Skip**) runs nothing, and Claude hears so with your
next message.

## Install and start

You need [Node.js](https://nodejs.org) 18 or newer, git 2.38 or newer, and
[Claude Code](https://claude.com/claude-code) signed in with `claude auth login`. Then:

```bash
git clone https://github.com/aikkala/branch-space.git ~/.branch-space/app && ~/.branch-space/app/scripts/install.sh
branch-space
```

(The install script installs what Branch Space needs and adds the `branch-space` command with `npm link`. It tells
you if Node.js, git or Claude Code is missing. It installs the latest release, not the newest change, so you get only
released versions from the first day; to get every change instead, choose **Every change** in **Settings → App
updates** afterwards. If Branch Space has no release yet, it installs the newest version.)

Your browser opens on the start screen. At the top, **Recent projects** lists the projects you used lately, newest
first (about five; **Show all** lists the rest). Click one to open it in one click, or to go to its page if it is
already open (it is marked "open", and says "Claude is working" when Claude is busy there). Projects open right now are
always listed first. The little **×** takes a project off the list (the folder is left alone). When you have more than
one Claude account, each project has a small "Claude account · …" pill beside its name to change it. Below the list you
can:

- **Open a project on this computer**: browse to a folder with a git project in it that isn't on the list. If the
  project isn't connected to a remote repository (like GitHub), the app tells you what that means before opening it.
  A folder that isn't a git project yet gets **Make this folder a project…**: after you confirm, Branch Space sets up
  git in it (with `main` as the main line), saves everything already in it as the first version (adding a short
  README first if the folder is empty), and opens it.
- **Download a project**: paste its address (`https://github.com/owner/project`, `owner/project`, or any git URL),
  choose where to save it, and it is downloaded and opened. GitHub addresses use SSH when this computer is set up
  for it, so private repositories work.
- **Start a new project**: type a name and choose where it goes (by default where downloads go). Branch Space makes
  the folder, sets up git with `main`, adds a README.md with the project's name and saves it as the first version, so
  tasks have a `main` to start from, then opens it. git needs your name and email for that (`git config --global
  user.name …` / `user.email …`); if they aren't set, it says so.

Both new-project paths offer **Also put it on GitHub**, private by default or public (anyone can see it). It is ticked
by default only when the GitHub command-line tool (`gh`, or `GH_BIN`) is installed and signed in; otherwise it says how
to set that up. It runs `gh repo create <name> --private|--public --source <folder> --remote origin --push`. If that
fails (offline, signed out, or you already have a project with that name on GitHub), the project is still kept and
opened, and the start screen says why GitHub didn't work.

A project that is only on this computer (made without GitHub, or whose GitHub step failed) can be put there later:
**Put it on GitHub…** in the project menu (the project's name at the top left) does the same step, with a name to
choose (the folder's name, made fit for GitHub) and private or public. It sends the main line, even when your folder
has another branch open, and from then on the page shows GitHub's buttons. The item only shows while the project has
no shared copy (no `origin`).

The start screen also checks that git and Claude Code are ready. `branch-space <folder>` opens a project straight
away (`branch-space .` for the folder you are in). See `branch-space --help` for options (`--background`, `--stop`,
`--port`, `--no-open`, `--home`).

### Without a terminal, and when you log in

Started with `branch-space`, the app runs as long as that terminal stays open. To do without:

```bash
branch-space --background     # start it, then close the terminal if you like
branch-space --stop           # end it
```

- `--background` waits until Branch Space answers, then says its address and how to stop it (and opens the browser,
  unless you add `--no-open`). If it can't start, it says why. If Branch Space is already running, it says so and starts
  no second one. A plain `branch-space` does the same when a copy is still starting or updating itself: it says so and
  starts nothing; try again in a minute.
- `--stop` ends the Branch Space that is running, however it was started. If Claude is working or commands are running,
  it warns that they will be interrupted and asks first; from a script, where nobody can answer, it refuses unless you
  add `--force`. What Claude did so far is kept, and autopilot carries on the next time. It only ever stops your usual
  Branch Space: a [test copy](#a-separate-test-copy---home) has its own (`branch-space --stop --home <folder>`), and
  other programs are left alone.

**Settings → App → Start Branch Space when I log in** (off by default) has your computer start it for you, in the
background and without opening a browser. Switching it on or off only changes what happens the next time you log in; the
Branch Space running now is left as it is. It then starts the same way, and at the same address, as the copy in which you
switched it on (also for `npm run self-host`), and updating, restarting and switching versions work as usual. When you
log out it ends, like your other programs, so Claude's work is interrupted then.

- This works on **Linux** and on a **Mac**, without administrator rights. On Linux it uses the computer's own login
  service (systemd) or, where there is none, the desktop's list of programs to start; on a Mac, the Mac's own list of
  things to start at login (a "launch agent"). On Windows the switch says it isn't available yet; `--background` and
  `--stop` don't need it.
- On a **Mac**, a message may say that a background item was added; it can be listed as "sh". Keep it allowed in System
  Settings → General → Login Items, or Branch Space won't start. After you log in, the Mac may also ask whether "node"
  may use a folder such as Documents: allow that if your projects are there. Branch Space's own folder (with
  `npm run self-host`, the one you downloaded it to) is best kept outside Desktop, Documents and Downloads, as the Mac
  may not let a program started at login read those; the switch warns you when it is in one of them.
- Branch Space remembers where your terminal finds Node.js, git, `claude` and `gh` at the moment you switch it on. After
  moving those, switch it off and on again. (A newer Node.js installed with nvm is found by itself.)
- Passwords, tokens and keys from your terminal are never written down. If you sign in with one (`GH_TOKEN`, for
  example), the switch says so: sign in with `gh auth login` or `claude auth login` instead.
- If Branch Space doesn't start at login, for example because its folder was moved, the reason is in the app log,
  `~/.branch-space/logs/app.log`. It is not tried again until the next login.
- A test copy never changes what starts at login.
- Before removing Branch Space from your computer, switch this off.

### A separate test copy (`--home`)

`branch-space --home <folder>` runs a separate test copy of Branch Space next to your usual one, for example to try
a new version, or so Claude can start a demo copy while building Branch Space. Setting `BRANCH_SPACE_HOME=<folder>`
does the same.

```bash
branch-space --home ~/branch-space-test ~/some-project
```

- Everything the test copy saves goes in that folder instead of `~/.branch-space`: recent projects, Settings, each
  project's tasks and records, Claude's working copies, downloaded copies of projects, the app log, and the
  customisation and "my version" records. Your usual Branch Space's saved things are never touched.
- It runs on its own: if your usual Branch Space is already running, the test copy starts apart from it on the next
  free port (and says so). Running `branch-space --home <folder>` again joins the test copy that uses that folder.
- New Claude accounts added in the test copy get their settings folders inside the test folder, so they never share
  a sign-in with your real accounts. (The **Default** account is still Claude Code's usual sign-in.)
- A test copy still runs from the same installed app as your usual Branch Space, so it never changes it: **Update
  app**, **Use my version**, **Try this branch** and **Go back to the official version** (and `--update`,
  `--official`) are only available in your main Branch Space. So is **Customise Branch Space…**: a test copy
  doesn't offer it. The top bar says **test copy**.

**The projects are still the real ones.** A test copy keeps its own records, but the project folders it opens are the
same: branches Claude makes and merges in a test copy are real, just as in your usual Branch Space. To experiment
without that, open a copy of the project (or a throwaway one, such as `npm run demo-repo`).

### Several projects at once

One Branch Space can keep several projects open, each with its own page, so you can have them in separate browser
tabs. Each project is still drawn in its own space: branches from different projects are never mixed.

- The **project menu** in the top bar (it shows the project's name) lists the open projects and says where Claude is
  working. Click one to go there, or **↗** to open it in a new tab. A pulsing dot on the menu means Claude is working
  in another open project.
- **Open another project…** opens the start screen in a new tab; the projects already open stay open and are listed
  there under **Recent projects**, marked "open".
- Running `branch-space <folder>` while Branch Space is already running opens that project in the running app (next to
  the others) instead of starting a second copy (unless that one keeps its things in another folder, see
  [`--home`](#a-separate-test-copy---home)).
- **Close this project** stops showing it. Nothing is deleted, and it can be opened again from the start screen. A
  project can't be closed while Claude is working in it.
- Claude keeps working in every open project, whichever one you are looking at.
- If the app restarts, a tab that still shows a project opens it again by itself.

### On a phone's home screen

When you reach Branch Space from a phone (for example over a private network to your computer), use **Add to Home
Screen** (Safari's share menu on iPhone, Chrome's ⋮ menu on Android). It gets Branch Space's icon and name, and
tapping it opens the app full-screen, without the browser's address bar. It opens the page you added it from: a
project's page opens that project, the start screen opens the start screen, so you can add one icon per project.
Android's Chrome only opens it full-screen when the address is `https://` (or the phone itself); over plain `http://`
it adds a shortcut that opens in the browser. iPhone opens it full-screen either way. There is no offline mode:
Branch Space works only while it can reach your computer.

The icon is drawn by `scripts/make-icons.mjs` (run it again after changing the drawing; it uses the computer's
Chrome to make the PNG sizes).

### Customise Branch Space

Anyone using Branch Space can change Branch Space itself and take part in making it. Press **Customise Branch
Space…** (on the start screen, or in the project menu). After a short explanation, Branch Space makes its own copy of
its code in `~/.branch-space/my-branch-space`, starting from the version you are running, and opens it as a normal
project: describe what you'd like, let Claude build it on branches, then try it and merge it as usual. The copy the
app runs from (`~/.branch-space/app`) is never changed, so the app you are using stays as it is while you work.

Branch Space remembers the customisation (in `~/.branch-space/customisation.json`), so pressing the button again,
now called **Continue customising Branch Space**, opens the same copy. Only one customisation should be in progress at
a time: when it's done, it is suggested to the official Branch Space, and you wait for it to be accepted before
starting another. Keep each one to a single idea; ones that mix several unrelated changes are likely to be turned down.
(This one-at-a-time rule is guidance: while a suggestion waits, the button warns that starting another isn't
recommended, but lets you. If the copy's folder is deleted, the next press starts a fresh one.) The copy's remote is the official repository, not the installed copy, so nothing is ever
sent into the copy the app runs from.

#### Suggesting it to the official Branch Space

The customised copy's page has **Suggest this to Branch Space** in the top bar. Pressing it checks that GitHub can be
used on this computer (if the GitHub command-line tool `gh` is missing, or nobody is signed in, it says in plain words
what to do instead), lists the changes that would be sent, and has Claude write a title and description from them,
which you can read and change. It reminds you of the rule (one customisation at a time, kept to a single feature) and
sends nothing until you tick that box and press **Send suggestion**.

This is the only way to send changes from the customised copy: it doesn't offer **Create a PR…**, and dropping a
branch onto its main line merges it here without suggesting a PR first. A PR made there earlier still shows how it is
going.

Sending puts the main line of your copy on a branch (`suggestion/<title>`) in your own GitHub fork of the official
repository (made with `gh repo fork` if you don't have one; the official repository's owner sends from the official
repository itself) and opens a pull request into the official `main`. The button then reads **Suggestion waiting for
review**, with a link. Branch Space asks GitHub how it stands every ten minutes (or **Check now**), remembering it in
`~/.branch-space/suggestion.json`:

- **Waiting**: changes made in the copy since can be added to it (**Add my latest changes…**). The **Customise Branch
  Space** button warns that starting another customisation now isn't recommended.
- **Accepted**: **Start a new customisation** finishes this one (its folder is deleted if everything in it was sent,
  otherwise kept) and makes a new copy; if the app runs your version, **Switch to the official version** is offered too.
- **Turned down**: **Keep my customisation** (change it and suggest it again) or **Discard it** (deletes the copy).

#### Using your customised version

When you have merged changes into the main line of your customised copy, its page shows **Use my version** in the
top bar. Pressing it (after a short explanation) waits until Claude has finished, then switches the installed app to
your version, installs it and restarts with the same projects open. If your version can't be installed (for example
the page doesn't build), the app goes back to the version it had and says so; if it stops right after starting, the
app goes back to the official version by itself. After more changes in the copy, the button reads **Use my latest
version**.

While your version runs, every page shows a **your version** tag next to the app's name and a **Running your
version · Go back to the official version** button (the start screen says so too). Going back keeps your changes in
the customised copy, so you can use them again later. Like updates, going back follows your choice in Settings → App
updates: with **Releases only** (the default) it goes to the newest official release, not to newer changes that
aren't released yet.

- **Updates**: when the official Branch Space has a new release (or, with **Every change** chosen, any new change),
  **Update app** brings it in and keeps yours. If the two clash, the app stays on the version it had and the button
  changes to **Official update clashes with your changes**, which explains how to fix it: in the customised copy, ask Claude to bring in the latest official Branch
  Space and sort out the clash, then press **Use my latest version**.
- **Accepted**: once the official Branch Space contains your changes (with **Releases only**, once a release has
  them), the button reads **Your changes are in the official version · Switch to it**.
- **If your version breaks the app**, go back from a terminal: close Branch Space (Ctrl-C where it runs, or `branch-space --stop`), then run
  `branch-space --official` and start it again with `branch-space`. If your version broke even that command, run
  `~/.branch-space/back-to-official.sh` (written when you switched; it only uses git and the official install
  script). By hand, it does: `cd ~/.branch-space/app && git checkout --force main && scripts/install.sh`.

#### Trying a branch before merging it

In your customised copy, select a branch: its side panel offers **Switch to this branch**, and the installed app switches
to that branch's code (as it is, before it is merged into the main line) and restarts with the same projects open,
waiting for Claude to finish first. It works like **Use my version**: if the branch can't be installed the app stays
as it was, if it stops right after starting the app goes back to what it ran before, and the way back from a terminal
(`branch-space --official`, or `~/.branch-space/back-to-official.sh`) still works.

While a branch is being tried, the tag next to the app's name reads **trying a branch**, and the top bar says
**Trying feature/x** with **Back to my version** (if you were running your version) and **Back to the official
version**. Once the branch is merged into your copy's main line (or removed), the top bar offers to go back to your
version. **Update app** waits while you try a branch: go back first, then update. If the branch gets more changes,
its side panel offers **Switch to its latest**.

For a risky branch (for example one that changes how Branch Space stores its records or settings), you can instead
run it by hand as a [separate test copy](#a-separate-test-copy---home), with its own records, next to your usual Branch
Space: in the branch's folder, run `npm install` and `npm run build`, then `node bin/branch-space.js --home <folder>`
(a plain `branch-space` would run the installed app, not the branch). A test copy still opens your real projects:
branches it makes and merges there are real.

How it works: your version is kept in the installed copy (`~/.branch-space/app`) on its own branch, `my-version`;
`~/.branch-space/my-version.json` remembers which branch is the official one (and, while a branch is being tried on the
installed copy's branch `trying-a-branch`, which branch it is and what to go back to). Switching is done by the `branch-space`
command while the server is stopped, like updates (`server/myversion.js`). Only an app started with the
`branch-space` command can switch (not `npm run self-host`); one started before this existed needs to be started again
first.

**Settings → App updates → Update to** chooses how the installed copy updates. **Releases only** (the default,
recommended) waits for a new release (a version such as v1.4 marked on the main line) and moves to the newest one;
until there is a release, nothing is offered. **Every change** gets every change to Branch Space as soon as it's made,
which may be less tested. A choice made there is kept in `~/.branch-space/updates.json`; if you never chose, you get
releases only. The choice applies to a customised version too, which then brings in official releases only.

To update: when GitHub has a newer release of Branch Space than the version installed (or, with **Every change**, any
newer version), an **Update app** button appears in the top bar (the app checks every 15 minutes; **Settings → App updates → Check for updates** looks right away). Pressing it waits until Claude has finished whatever it is doing,
then downloads the new version, installs it with `scripts/install.sh` and restarts with the same projects open. If
the new version can't be installed, the app goes back to the version it had and says so. (Copies installed before
this button existed need one update by hand: `branch-space --update`, then restart it.) `branch-space --update`
also works from the terminal at any time.

**Settings → App → App log** shows what the app did lately and anything that went wrong: starting, updating (what git
and npm printed), errors behind a failed request, and crashes, also from before the last restart. While the app
restarts, its page can't be reached (a proxy in front of it may answer "502 Bad Gateway"); the page then says so in
plain words, and the log shows afterwards what happened. It is kept in `~/.branch-space/logs/app.log` (with the
older part in `app.log.1`), written by the server, the `branch-space` command and `scripts/self-host.sh`.

### How customising works, if you know git

Customising is ordinary git underneath, so you can mix the app's buttons with your own work. There are two clones:

- **Your customised copy**, `~/.branch-space/my-branch-space`, is where you work (it gets a number, such as
  `my-branch-space-2`, if an earlier copy is still there). Its `origin` is the official repository. Open it in your own
  editor, branch, commit, merge and pull by hand: the buttons work on whatever you have committed. Keep `origin` as it
  is, because suggestions go to the GitHub repository it names.
- **The installed copy**, `~/.branch-space/app`, is what runs. Don't edit it by hand: updates and version switches
  move its branches around and can throw your edits away.

What the buttons do:

- **Use my version** fetches your copy's `main` into the installed copy, checks it out there as `my-version`, installs
  it and restarts. **Switch to this branch** does the same with one of your other branches, as `trying-a-branch`. If
  the install fails, or the app crashes within a minute of restarting, it goes back automatically.
- **Use my latest version** takes your copy's `main` as it is now, even if you rewrote its history (reset, amended or
  rebased it): of the version the app ran before, it keeps only the official changes **Update app** brought in, so a
  change you took out stays out.
- **Update app**, while you run your version, merges the official changes into `my-version`. Your customised copy only
  gets them when you pull.
- **Suggest this to Branch Space**, on a branch, pushes that branch's changes to `suggestion/<title>` in your GitHub
  fork and opens a pull request into the official `main`. If the branch builds on other changes of yours, only its own
  are sent, as one commit. **Suggest all of my version** does the same with your whole `main`. Adding later changes
  force-pushes the `suggestion/…` branch, so make fixes in your copy, not on that branch.

If you rebase or amend `main` while the app runs your version, go back to the official version before using yours
again. Otherwise the app merges the old and new versions, and a commit you dropped can come back.

**The way back** to the official version: close Branch Space, run `branch-space --official`, and start it again. If
that command is broken too, run `~/.branch-space/back-to-official.sh`. Your customised copy isn't touched.

**For a risky branch** (say, one that changes how Branch Space stores its records or settings), you can run it by hand
as a [separate test copy](#a-separate-test-copy---home) instead of switching to it. Check the branch out, then in its
folder run:

```bash
npm install && npm run build
node bin/branch-space.js --home ~/branch-space-test   # plain `branch-space` would run the installed copy
```

Your usual Branch Space's records stay untouched, but a test copy still opens your real projects, so branches it makes
and merges there are real.

The app keeps track of all this in `~/.branch-space/`: `customisation.json` (where your copy is), `my-version.json`
(how to get back from your version or a branch) and `suggestions.json` (what you have suggested). Don't edit them
casually.

**Only have an idea?** You don't need to build it. **Settings → App → Report an issue…** lets you write it yourself, or
tell Claude and have it written for you. You check the text before it is posted as a public issue on Branch Space's
GitHub page.

## Developing Branch Space

```bash
npm install
npm run demo-repo              # optional: creates ~/branch-space-demo with a few branches
REPO=~/branch-space-demo npm run dev
```

Open http://localhost:5173 (without `REPO`, it starts on the start screen). For a production build, run `npm run build && REPO=… npm start`, then open
http://127.0.0.1:3001.

To develop Branch Space with Branch Space, run `npm run self-host`. It serves this repo from a pinned copy of
`main` (so merges don't change the code under the running server). When `main` has changes the running app
doesn't have yet, an **Update app** button appears in the top bar. Pressing it restarts the app with the latest
`main`; if Claude is still working, it waits until every job (and idea search) has finished, in every open project, and new work can't be
started meanwhile (**Cancel** undoes the request). If the new version can't be built, the app goes back to the
version it was running. Running `npm run self-host` again by hand also picks up what you have merged.
`npm run self-host -- --background` runs it without keeping the terminal open, and `npm run self-host -- --stop` (or
`branch-space --stop`) ends it.

To try out what Claude built on a branch before merging it, select the branch and press **Try this branch** in the
side panel. The app restarts using that branch's code (again waiting until Claude has finished, with **Cancel** to
undo). While it runs from another branch, the top bar says **Trying feature/x · Back to main**; **Update app** then
follows that branch. If the branch can't be built, the app stays on the one it was running.

You can also try a branch that is only on GitHub (select **origin/feature-x** and press **Download and try this
branch**), or an open PR, also one from someone else's copy of the project: **Try it** in **Waiting on GitHub**, or
**Try it in the app** in a PR's review. The PR's code is downloaded the same way reviews do, and downloaded again when
the PR changes (then **Update app** offers the newer version). Before trying someone else's code, the app warns that it
will run on this computer with access to your files and sign-ins, and offers to have Claude review it first. When a
tried PR is accepted or closed, the top bar offers to go back to main. (An app started with `npm run self-host` before
this existed needs to be started again first.)
Branches made before this button existed can't switch back by themselves (the app warns you first): stop the app
and run `npm run self-host` again, which always starts from `main` (or `BRANCH=name npm run self-host` for another
branch).

### The phone tour

`npm run phone-tour` looks at every screen the way a phone shows it, so phone layout problems can be found and checked
without a phone. It starts a sealed-off test copy of Branch Space (its own temporary folder, a demo project, sample
chats, tasks and jobs, a spare port, a stand-in for Claude that does nothing, and a stand-in for GitHub that knows one
made-up open PR with a clash and a finished review by Claude, so the PR review window is checked too), checks that it really
is sealed off from your own projects before taking any picture, takes screenshots of each screen and window at
the phone sizes 390×844 and 360×740 (as a touch screen) and the desktop sizes 1280×800 and 1920×1080 (with a mouse)
in a browser of its own (it also opens a second small project, "notes", in its own folder, for the screens that need a second project), and stops and removes everything again. The sample data has a branch for each state of Claude's work:
finished (`feature/farewell`, screens `branch-done` and `branch-done-end`), stopped by the usage limit
(`feature/excited`, `branch-failed`) and **still being built** (`feature/time-of-day`, screens `branch-working` and
`branch-working-end`): its plan is 3 of 5 steps done (so the progress bar shows), with what Claude is doing now,
"Stop Claude", Claude's steps with their output and the command it is on still running, and results kept from an
earlier run at the end of the panel. No Claude runs for it: the app normally marks work that was going when it
started as interrupted, but the test copy is started with `BRANCH_SPACE_SAMPLE_JOBS=1`, which keeps a job marked as
the tour's sample running, only in a test copy (one started with its own `--home` folder); a real project never has
such a job, and "Stop Claude" on it simply ends it. Screens only a desktop has (the Console beside the chat, the
branch panel beside the chat) are taken at the desktop sizes only, and phone-only ones (the "More" menu) at the phone
sizes only. Screens where people type (the chat box, a new task, editing a task, a new job in the Console, a new
branch, writing an issue) are also taken at the phone sizes with the screen 300px shorter and the text box focused,
as with the on-screen keyboard open.

Just before each picture the page is checked for:

- sideways scrolling, and things partly off the left, right or bottom edge of the screen (or of a pane that doesn't
  scroll);
- things on top of each other: buttons, text boxes or text drawn over one another, or hidden under a sticky or fixed
  bar that can't be scrolled away (dialogs, menus and pop-ups are meant to sit on top and don't count);
- text cut off by its box, and text shortened with "…" (listed apart, as that is often on purpose);
- button labels on two or more lines, and rows of buttons broken onto two rows (a row meant to stack can be marked
  with a `data-tour-stack` attribute in the page, or listed in `STACK_OK` in the tour, and a button whose label may
  wrap with `data-tour-wrap-ok` or in `WRAP_OK`, each with a comment saying why; links inside a sentence flow
  with its words and are not counted);
- buttons in a fixed grid that don't fit their cell (wider than the grid, a label spilling past the button's edge, or
  one on top of its neighbour; a grid meant to may be marked `data-tour-grid-ok`). These three are **failing checks**: when either finds anything not on those
  lists, the tour says so in its last line ("Phone tour FAILED: …"), lists them under "Failing checks" at the top of
  `report.md` and `index.html`, and ends with exit code 1. Everything else here is a finding to look at;
- buttons too small for a finger (phone sizes only);
- whether the screen shows what it should: each screen in the tour's list says what must be on it, and is reported
  as not reached when that is missing;
- with the keyboard open: whether the text box and its send or save button are still in sight.

Each run is compared with the tour's last full run (a run with `--only`, `--phone-only` or `--desktop-only` is not
remembered as one; remembered in its own folder in the system's temporary folder,
never in a project) or with the folder given by `--compare`: changed pictures are listed with roughly how much and
where they changed, and shown before and after, with the changes marked in red. The computer's live memory and CPU
use, which the Console and job cards show, are written the same way in every picture so they don't count as changes. `--look` afterwards has Claude (the
real `claude -p`, read-only, on the screenshot folder only) look at every picture and note what looks wrong
(overlaps, cut-off text, odd spacing, crowded or empty screens, buttons broken onto two rows); this uses your Claude
usage, so it is off unless asked for. The test copy itself always keeps its stand-in for Claude.

`--sense` is a separate check, "does this screen make sense?", also off unless asked for as it uses your Claude usage.
Each screen in the tour's list (`SCREENS` in `scripts/phone-tour.mjs`) has a `situation`: a line in plain words
saying where the person is and what they most want there (for example "Claude is halfway through building this
branch; the person mainly wants to follow along, see how far it has got, or stop it"); a new screen should get one
too, and screens without one are skipped. With `--sense` the tour also reads, on each such screen, the headings,
buttons, links and text boxes in sight from top to bottom. Afterwards Claude (the real `claude -p`, read-only, as
for `--look`) gets one phone screenshot of each screen and, when desktop sizes are taken (not `--phone-only`), one
desktop screenshot too (the first desktop size, 1280×800 by default), each with its situation and that list, a few
screens at a time, and judges whether the screen makes sense for that situation: whether what the person most needs
is easy to find, and whether anything is confusing, out of place or missing. Phone and desktop are judged apart, as a
screen can be clear on one and confusing on the other. The verdicts ("clear", "mostly clear" or "confusing") and
findings go into `report.md` under "Does it make sense": how many screens got each verdict on phones and on desktop,
the screens whose phone and desktop verdicts differ, the verdicts that changed since the earlier run (phone compared
with phone, desktop with desktop), and then each screen on one line ("phone: confusing · desktop: mostly clear", the
confusing screens first) with its findings marked phone or desktop. `index.html` shows the same line under each
screen's name and the findings beside each picture. `--sense --desktop-only` judges only the desktop screens without
redoing the phones: the earlier run's phone verdicts (when it had `--sense`) are shown beside them, marked "earlier
run". `--look` stays the layout check; the two can be asked for together. Try it on a few screens first, for example
`--only branch-working,chat --phone-only --sense`.

The full tour takes about 18 minutes, so it is not run after every change. When fixing layout problems, start from the
findings you were given (an issue or an earlier report) and run only the affected screens with `--only <screens>
--phone-only` (`--list` shows their names). Run the full tour at the end of a change only when it touches the shared
styles, the frame around every page (top bar, windows, panels shared by many screens) or the tour itself. Once a day,
run the full tour on the main branch (for example after the day's work is merged): it catches what only shows once two
changes are both in, and its comparison with the previous run shows what changed since then. To keep that daily run
as a job in the Console, run it there and keep it as a job; it can then be run again with one click each day.

The pictures, `report.md` (a summary, then per screen and size a short list of each kind of problem) and
`index.html` (all of them on one page, the findings beside each picture, with a switch to show only the ones with
something to look at) go to the folder it names at the end. Options: `--out <folder>`, `--sizes 390x844,360x740`,
`--desktop-sizes 1280x800,1920x1080`, `--phone-only` (a quicker run without the desktop sizes), `--desktop-only` (only
the desktop sizes, for example with `--sense`), `--only chat,console`,
`--mouse` (the phone sizes with a mouse), `--compare <folder>` or `--no-compare`, `--look` (and `--look-model
<model>`), `--sense` (and `--sense-model <model>`), `--app <folder>` (another copy of Branch Space with its page built, for before/after), `--serve` (keep the
test copy running to look around by hand), `--list` (the screens).

`--theme <id>` takes every picture in that theme (an id from `web/src/themes.js`: `space`, `jungle`, `circuit`,
`circuit-light`, `sewer`, and the light versions `space-light`, `jungle-light`, `sewer-light`), set in each picture's fresh browser profile as if chosen in Settings → Look; a run in
another theme than the default is remembered and compared apart from the default theme's runs. A change to the
shared styles is checked in a light theme too, as they share one light layer: `npm run phone-tour -- --out <folder> --theme circuit-light`.
`--styles` also saves the computed colours of every element in sight for each picture (`styles/` in the folder), and
`node scripts/tour-styles.mjs <before folder> <after folder>` compares two such runs element by element. Run it with
`--app` on a copy from before a change to show that the change left a theme's colours exactly as they were (the
pictures alone can't, as stars and fireflies are placed at random).

### Running from a remote address

`REPO` can also be a git remote URL instead of a folder:

```bash
REPO=https://github.com/owner/project.git npm run dev     # or git@github.com:owner/project.git
```

Branch Space then downloads its own copy into `~/.branch-space/clones/` (or `CLONE_DIR`) the first time, and works
on that copy's branches. It fetches from the remote when it starts, every two minutes, and when you press
**Get latest** in the top bar:

- branches that are new on the remote appear,
- branches that are only behind the remote move forward to match it,
- branches with commits of their own here (for example merges you made in Branch Space) are left untouched, and so
  are branches Claude is working on.

It never pushes by itself: what you build and merge stays in the local copy until you create a PR or press **Send main to GitHub** or **Send this branch to GitHub**. Private repositories work if `git clone` of that
URL works in your terminal (SSH key or credential helper); there is no password prompt. A token in the URL works
too, and is hidden in the UI and logs.

With a folder, the app works on its local branches and does not push or fetch.

Requirements: Node 18+, git ≥ 2.38 (for `git merge-tree --write-tree`), and the `claude` CLI logged in with
`claude auth login` (a claude.ai subscription).

Billing: jobs use the CLI's subscription login. `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` are removed from
Claude's environment unless you set `BRANCH_SPACE_USE_API_KEY=1`. The dollar figure in the side panel is the CLI's
estimate at API prices, not a charge.

### Settings (environment variables)

| Variable | Default | |
|---|---|---|
| `BRANCH_SPACE_HOME` | `~/.branch-space` | Where Branch Space keeps everything it saves; another folder makes it a separate test copy (the same as `branch-space --home`) |
| `REPO` | — | Repository to show: a folder or a git remote URL (or pass it as the first argument to `server/index.js`) |
| `CLONE_DIR` | `~/.branch-space/clones/<name>-<hash>` | Where the copy of a remote `REPO` is kept |
| `REMOTE_SYNC_SECONDS` | `120` | How often to fetch a remote `REPO`; `0` turns automatic fetching off |
| `PORT` | `3001` | API port |
| `DEFAULT_BRANCH` | GitHub's default, then `main`/`master`/… | The main line, when none is chosen in Settings |
| `DATA_DIR` | `~/.branch-space/<repo>` | Job records, Claude logs and temporary worktrees |
| `CLAUDE_MODEL` | CLI default | Passed to `claude --model` |
| `CLAUDE_ALLOWED_TOOLS` | `Bash,Read,Edit,Write,Glob,Grep,TodoWrite` | Tools Claude may use without asking |
| `CLAUDE_BIN` | `claude` | Path to the Claude Code CLI |
| `GH_BIN` | `gh` | Path to the GitHub CLI, used for creating PRs |
| `PR_CHECK_SECONDS` | `120` | How often to ask GitHub whether open PRs have been accepted; `0` turns it off |

## How it works

```
web/ (React, SVG)  ⇄  /api + /ws  ⇄  server/ (Express)  ⇄  local git repo
                                          └─ one `claude -p` process per job, each in its own git worktree
```

- `server/repo.js`: reads branches and commits, checks merges with `git merge-tree` (no checkout needed;
  results are cached per commit pair), and performs merges. If the target branch is checked out, it merges in
  that working copy so the files stay in sync; otherwise it uses `commit-tree` + `update-ref`.
- `server/jobs.js`: creates the branch and a worktree, then runs Claude Code headless
  (`--output-format stream-json`) in it, streams its activity to the UI, commits anything left uncommitted, and
  removes the worktree.
- `server/loginStart.js`: "Start Branch Space when I log in". Writes `~/.branch-space/login/start.sh`, which runs
  `bin/branch-space.js` or `scripts/self-host.sh` with the PATH and a few named settings of the copy it was switched on
  in, and has the computer run that at login through a "starter": a systemd user service
  (`~/.config/systemd/user/branch-space.service`), an entry in `~/.config/autostart`, or on a Mac a launch agent
  (`~/Library/LaunchAgents/branch-space.login.plist`). A starter for Windows would be added to `STARTERS` there. On
  Linux, `server/desktopEnv.js` takes over the desktop's settings (its screen) once the desktop is there, since the
  service starts before it.
- `server/background.js`, `server/running.js`, `server/stopApp.js`: `--background` and `--stop`. A running copy is
  recognised by its answer to `GET /api/hello` (with the folder it keeps its things in) and a note in
  `~/.branch-space/running/`, and is stopped by asking it (`POST /api/stop`), never by its port or process number alone.
- `server/suggest.js`: asks Claude for ideas in a temporary read-only checkout of the branch (only `Read`, `Glob`
  and `Grep` are allowed), turns its JSON reply into ideas with branch names, and keeps them in `DATA_DIR`.
- `server/prs.js`: pushes a branch (to `origin`, or to a fork made with `gh repo fork` when `origin` refuses),
  opens the PR with `gh pr create`, keeps a record per branch in `DATA_DIR/prs.json`, and polls `gh pr view` for
  its state. When a PR the app runs from is merged, it fast-forwards the default branch from `origin` and asks the
  updater to switch back to it.
- `server/codemap.js`: reading code and changes from git alone: finds classes and functions with per-language
  patterns (JS/TS, Python, Go, Ruby, Java/Kotlin/C#, Rust, PHP, Swift), what a file imports, and which lines a
  `git diff -U0` changes; Code Space is built on it. `fileDiff()` (route `GET /diff?from=&to=&path=[&symbol=&kind=]`)
  gives one file's changes for the diff window (`web/src/DiffDialog.jsx`), optionally only the hunks touching one
  class or function.
- `server/reviewView.js`: the review view of a branch (`GET /review-view?branch=`) or a PR
  (`GET /prs/<n>/review-view?base=&branch=`): what was asked (the task or the PR's description, and what counts as
  done), and, from Code Space's comparison with the base, the parts, files, classes and functions changed,
  description mismatches and what may be affected. Shown by `web/src/ReviewView.jsx`; Claude's PR review is told
  about the change from it too.
- `server/evidence.js`: Evidence (`docs/evidence.md`): reads Claude's `.branch-space/evidence/<branch>.yaml`, lays
  out the review view's Evidence step (claims, gaps, unexplained changes), runs Branch Space's own checks in fresh
  copies (`POST /evidence/check`), serves the pictures kept in `DATA_DIR/evidence/<branch>/` and writes the PR comment.
- `server/review.js`: downloads a PR's code from GitHub (`refs/pull/N/head`, into `refs/branch-space/pr/N`, which
  isn't drawn), and has Claude review it read-only in a temporary checkout; reviews are kept in
  `DATA_DIR/reviews.json`. Posting comments and reviews goes through `gh pr comment` / `gh pr review`
  (`server/github.js`).
- `server/prText.js`: writes a new PR's title and description: gives Claude (`claude -p`, no tools) the branch's
  commits, diffstat and diff against the default branch (long diffs are cut short) plus the task and summary, and
  parses its JSON reply (`POST /api/prs/draft`).
- `server/remote.js`: when `REPO` is a URL, clones it and keeps local branches up to date from `origin`
  (create new ones, fast-forward ones that are behind, leave everything else alone).
- `web/src/layout.js`: assigns each branch the commits on its first-parent chain, packs branches into lanes,
  and draws S-curves where branches fork and merge.

## Safety

Claude runs **on this machine** with `acceptEdits` and the tools in `CLAUDE_ALLOWED_TOOLS` (including Bash), inside
a worktree under `DATA_DIR`. That is fine for your own repos. For anything less trusted, run the server in a
container. The server listens on 127.0.0.1 only and has no authentication.

## Not done yet

- GitHub: accepting (merging) PRs from the app, and comments on single lines of code (reviewing, commenting,
  approving and asking for changes work, see above)
- Answering Claude's questions mid-task (for now it is told to decide and note its assumptions)
- Follow-up tasks on an existing branch, deleting branches, cancelling a running job
- Stable lanes: lanes can reshuffle when branches are added or removed
- 3D view

## License

MIT, see [LICENSE](LICENSE).
