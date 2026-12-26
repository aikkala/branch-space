// Errors from sending to GitHub, creating a PR, releases, clearing merged branches and the PRs view say "GitHub
// doesn't know who you are yet" when GitHub wants a sign-in (server/prs.js, publish.js, releases.js, cleanup.js,
// github.js), or "Git couldn't sign in to GitHub" when a push over https couldn't sign in even with the GitHub CLI's
// sign-in (githubSignInHelp in server/git.js). The notice that shows such an error then offers "Sign in to GitHub"
// (GithubSignIn) instead of leaving the person to find a terminal.

/** Does this error text say that GitHub needs a sign-in? */
export const needsGithubSignIn = (text) =>
  /doesn['’]t know who you are yet|couldn['’]t sign in to GitHub/i.test(String(text ?? ''));
