# Building a task in Claude's cloud (trial)

Goal: let Branch Space run on a small always-on machine (such as a Raspberry Pi) and send the heavy building work to
Claude's cloud (Claude Code on the web) instead of running Claude Code on that machine.

## What was found out (December 2026, Claude Code 2.1.331)

**Starting a cloud session from a script: possible, officially.** The `claude` command has a `--cloud` option
(`--remote` is an older name for it):

```bash
claude --cloud "Fix the authentication bug in src/auth/login.ts"
```

- It makes a new cloud session with that description as its first message. When it doesn't stay open to follow the
  session, it prints `Created cloud session: <title>`, `View: https://claude.ai/code/session_…?from=cli&m=0` and
  `Resume with: claude --teleport <id>`, then exits. `--name` sets the session's name.
- It refuses piped input together with a description, so it has to be started with no input attached.
- The session clones the project from **GitHub** (the folder's `origin`), at the branch the folder has checked out,
  not from the files on this computer. Work that isn't on GitHub is not there. (Without the Claude GitHub app on the
  repository it uploads a bundle of the local repository instead, but then it can't push back, so Branch Space only
  offers the cloud for projects on GitHub.)
- Requirements: a claude.ai sign-in (Pro, Max, Ultra, Team, or Enterprise with the right seats; not an API key or
  Bedrock/Vertex), cloud sessions allowed by the organisation, and GitHub connected to the Claude account (the Claude
  GitHub app, or `/web-setup`).
- A cloud session may push any branch name: GitHub's own branch protection decides, the cloud's proxy only refuses
  deleting branches and pushing tags. So the session can be told to push its work as the branch Branch Space would
  have made for the task.
- Network access in the cloud is "Limited" by default: package registries, GitHub and cloud SDKs, plus domains added
  to the cloud environment. Downloading from other sites needs those sites added (or "Full" access) in the
  environment's settings on claude.ai.

Sources: <https://code.claude.com/docs/en/claude-code-on-the-web>, <https://code.claude.com/docs/en/cloud-environments>,
<https://code.claude.com/docs/en/cli-reference>, and `claude --help`.

**Following a session and knowing when it has finished: no official way.** There is no documented command or API
that tells a script whether a cloud session is still working or has finished. `claude --teleport` and `/tasks` are for
a person at a terminal; `claude -p "…" --cloud <id>` only sends the session another message. So Branch Space does not
ask the session; it watches **GitHub** for the branch the session was told to push. That is an ordinary, reliable
check (`git ls-remote`), not a workaround, but it means:

- Branch Space only learns that the work is done when the branch appears. The session is told to push once, at the
  end; the branch counts as finished once it has stayed the same for about a minute.
- It can't tell a session that failed or stopped from one that is still working. After 4 hours with nothing pushed
  (`CLOUD_GIVE_UP_HOURS`), the task is marked as not finished. The person can also stop waiting at any time.
- If Claude asks a question in the cloud session, it is answered on claude.ai (the task's window links to the session),
  not in Branch Space's chat.

## How the trial works

- A waiting task's window has **☁ Build in Claude cloud** (greyed out, with the reason, when the project isn't on
  GitHub). Branch Space first checks that the task's starting branch is on GitHub with all of this computer's work,
  picks the branch name it would normally give the task (also free on GitHub), and runs `claude --cloud` in the
  project's folder with the Claude account chosen for the project.
- The task then shows as **Building in the cloud** in the task list, with a link to the session. Autopilot leaves it
  alone. Every minute Branch Space checks GitHub for its branch; when it is there and settled, it is downloaded as a
  branch here, the task is marked done (ready for review, like any other), and the person is told (Settings →
  Notifications).
- If the cloud session can't be started, the reason is shown and the task stays waiting. If nothing comes back in
  time, or the person stops waiting, the task "didn't finish" and offers **Try in the cloud again** or **Build it
  here instead**.
- Reviewing and merging happen here, as before. Autopilot never uses the cloud in this trial.

Everything for this is in `server/cloud.js` (with `web/src/cloudBuild.js` for the page and its buttons in the task
window, `web/src/Dialogs.jsx`), so it can be removed easily: the task list only knows the extra `'cloud'` status.

## What it can't do (yet)

- **Data that isn't in git** (large files, `.env`, data folders) is not in the cloud. Branch Space's "bring along"
  setting does not apply there. The task's description has to say how to get such data, for example "download the
  test data from https://… into `data/`" (and that site has to be allowed in the cloud environment's network
  settings), or the task has to manage without it.
- Things Branch Space normally gives a job here are missing in the cloud: Code Space's `branch-space` command,
  attached files and pictures, other linked projects, the task's own model choice, and the evidence checks Branch
  Space runs after a local build (they can still be run from the review view).
- It was not possible to try a real cloud session while building this (that would use the person's Claude plan), so
  the exact text `claude --cloud` prints is taken from its documentation and its own program; Branch Space looks for
  the `claude.ai/code/session_…` address anywhere in what it prints.
