/** The start screen's "Claude accounts" check, when it failed (no account is signed in), or null. */
export const signedOutCheck = (checks) => (checks ?? []).find((c) => c.accounts && !c.ok) ?? null;
