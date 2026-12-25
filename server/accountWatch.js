import { EventEmitter } from 'node:events';
import { whenText } from './notify.js';

/** How long before a sign-in ends the person is told. */
export const SOON_MS = 3 * 24 * 60 * 60 * 1000;
/** How often accounts are looked at: signed-in ones rarely, signed-out ones often (they may be signed in elsewhere). */
export const CHECK_MS = 60 * 60 * 1000;
export const CHECK_OUT_MS = 60 * 1000;

/**
 * Follows whether the Claude accounts in use are signed in, so the person hears before a sign-in ends rather than
 * when work fails. `accounts()` gives the accounts to follow ({ id, name, dir }), `status(account)` asks Claude Code
 * (see signInStatus in accounts.js). Emits 'out' (account) when one needs signing in, 'in' (account) when one is
 * found signed in that wasn't known to be, and 'change' (account) whenever what the page shows of it changes.
 * `notify` and `describe(id)` (its open projects) as in LimitWatch.
 */
export class AccountWatch extends EventEmitter {
  constructor({ accounts, status, notify = () => {}, describe = () => ({ projects: [] }), now = () => Date.now() }) {
    super();
    Object.assign(this, { accounts, status, notify, describe, now });
    this.known = new Map(); // id -> { signedIn, expiresAt, refusedAt, since, checkedAt, soonFor }
  }

  /** What is known about account `id`: { signedIn: true | false | null, expiresAt }. */
  view(id) {
    const k = this.known.get(id ?? 'default');
    if (!k) return { signedIn: null, expiresAt: null };
    const ended = k.expiresAt != null && k.expiresAt <= this.now();
    return { signedIn: k.signedIn && ended ? false : k.signedIn, expiresAt: k.expiresAt };
  }

  /** Look at every account that is due. */
  async tick() {
    const due = this.accounts().filter((a) => {
      const k = this.known.get(a.id);
      return !k || this.now() - k.checkedAt >= (this.view(a.id).signedIn === false ? CHECK_OUT_MS : CHECK_MS)
        || (k.signedIn && this.view(a.id).signedIn === false);
    });
    await Promise.all(due.map((a) => this.check(a)));
  }

  /** Ask Claude Code about `account` now. `fresh`: the person has just signed it in, so an earlier refusal is over. */
  async check(account, { fresh = false } = {}) {
    const asked = this.known.get(account.id);
    const res = await Promise.resolve(this.status(account)).catch(() => ({ signedIn: null }));
    // (Refused or asked again meanwhile: that is newer.)
    if (this.known.get(account.id) === asked || fresh) this.learn(account, res, { fresh });
    return this.view(account.id);
  }

  /**
   * What Claude Code says about `account` (`res`, see signInStatus). After a refused run it may still say "signed in":
   * that counts only once the sign-in is another one (it ends at another time).
   */
  learn(account, res, { fresh = false } = {}) {
    const before = this.known.get(account.id);
    if (res.signedIn == null) {
      // Couldn't tell: what was known stays, and it is asked again later.
      this.known.set(account.id, { signedIn: null, expiresAt: null, ...before, checkedAt: this.now() });
      return;
    }
    const expiresAt = res.expiresAt ?? null;
    const still = !fresh && before?.refusedAt && res.signedIn && expiresAt === before.expiresAt;
    this.set(account, { signedIn: res.signedIn && !still, expiresAt, refusedAt: still ? before.refusedAt : null });
  }

  /**
   * A Claude run on `account`, started at `startedAt`, was turned away because it isn't signed in. (Not news when the
   * account was signed in again after the run started: it still used the old sign-in.)
   */
  refused(account, startedAt = this.now()) {
    const k = this.known.get(account.id);
    if (k?.signedIn && k.since > startedAt) return;
    this.set(account, { signedIn: false, expiresAt: k?.expiresAt ?? null, refusedAt: this.now() });
  }

  /**
   * A Claude run on `account` finished, so it is signed in after all, if the run started after the refusal (one going
   * since before may still be let through for a while).
   */
  worked(account, startedAt = this.now()) {
    const k = this.known.get(account.id);
    if (k?.refusedAt && startedAt > k.refusedAt) {
      this.set(account, { signedIn: true, expiresAt: k.expiresAt > this.now() ? k.expiresAt : null, refusedAt: null });
    }
  }

  set(account, { signedIn, expiresAt, refusedAt }) {
    const before = this.known.get(account.id);
    const turned = before?.signedIn !== signedIn;
    const moved = (before?.expiresAt ?? null) !== expiresAt;
    // since: when this sign-in was first seen (null: it was there already when the app started looking).
    const since = !before ? null : turned || moved ? this.now() : before.since;
    const entry = { signedIn, expiresAt, refusedAt, since, checkedAt: this.now(), soonFor: before?.soonFor ?? null };
    this.known.set(account.id, entry);
    if (turned) {
      if (!signedIn) this.tell(account, 'out', `Claude is signed out of the account “${account.name}”, so it can't work there until you sign in again`);
      this.emit(signedIn ? 'in' : 'out', account);
    }
    if (signedIn && expiresAt != null && expiresAt - this.now() <= SOON_MS && entry.soonFor !== expiresAt) {
      entry.soonFor = expiresAt;
      this.tell(account, 'soon', `Claude's sign-in for the account “${account.name}” ends at ${whenText(expiresAt, this.now())}: sign in again before then so its work isn't interrupted`);
    }
    if (turned || moved) this.emit('change', account);
  }

  tell(account, about, what) {
    const { projects } = this.describe(account.id);
    this.notify({ kind: 'signin', key: `signin:${account.id}:${about}:${this.now()}`, project: projects?.length === 1 ? projects[0] : null, what });
  }

  /** Keep looking, from `firstMs` after now. */
  start({ everyMs = 30_000, firstMs = 3000 } = {}) {
    const go = () => this.tick().catch(() => {});
    setTimeout(go, firstMs).unref?.();
    setInterval(go, everyMs).unref?.();
    return this;
  }
}
