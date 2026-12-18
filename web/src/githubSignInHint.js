// Errors from sending to GitHub, creating a PR, releases, clearing merged branches and the PRs view say "GitHub
// doesn't know who you are yet" when GitHub wants a sign-in (server/prs.js, publish.js, releases.js, cleanup.js,
// github.js). The notice that shows such an error then offers "Sign in to GitHub" (GithubSignIn) instead of leaving
// the person to find a terminal.

/** Does this error text say that GitHub needs a sign-in? */
export const needsGithubSignIn = (text) => /doesn['’]t know who you are yet/i.test(String(text ?? ''));
