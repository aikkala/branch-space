// What the chat card for a site Claude asked to open says (server: Chats.openSiteMessage, role 'open-site'), in each
// state: waiting for the person ('asking'), added to the sites chats may open ('added'), not wanted ('declined'), not
// possible ('refused': not a site, *, an IP address, a whole country's domain, list full) or allowed already ('already').

/** Where the person sees and removes the sites chats may open (kept for every project). */
export const SITES_SETTING = 'Settings → Claude → What chat Claude may open';

/** Hover text of "Allow for all projects". */
export const ALLOW_SITE_HINT = `Add this site (with its subdomains) to ${SITES_SETTING}, for the chats of every project. Claude may then open its pages with WebFetch, not in its current reply: once you have answered its cards, Claude carries on by itself (unless you have written since). A site sees the addresses Claude opens on it, so allow only sites you trust. Remove it there any time.`;

/** Hover text of "Not now". */
export const DECLINE_SITE_HINT = 'Leave it out. Claude is told and carries on without it (WebSearch still works; by itself once you have answered its cards, unless you have written since), and won\'t ask for it again unless you bring it up.';

/**
 * The card's label, tone ('' | 'off' | 'failed'), its hover text and the buttons it shows (`allow`, `decline`), with
 * `allowOff`: why Allow is there but can't be pressed, for message `m`.
 */
export function openSiteCard(m) {
  switch (m.status) {
    case 'added':
      return { label: 'Added: chats may open this site', tone: '', hint: `Claude can open its pages from its next reply on. Remove it in ${SITES_SETTING}.`, buttons: [] };
    case 'declined':
      return { label: 'You chose not to allow this site', tone: 'off', hint: `Nothing was added. You can still add it yourself in ${SITES_SETTING}.`, buttons: [] };
    case 'already':
      return { label: 'Claude asked to open a site chats may open already', tone: 'off', hint: `It is in ${SITES_SETTING}${m.holder === '*' ? ' (any site is allowed)' : m.holder ? ` (under ${m.holder})` : ''}.`, buttons: [], already: true };
    case 'refused':
      return { label: 'Claude asked to open a site that can’t be allowed', tone: 'failed', hint: m.reason ?? '', buttons: ['allow'], allowOff: m.reason || 'This site can’t be allowed' };
    default:
      return { label: 'Claude asks to open a site', tone: '', hint: ALLOW_SITE_HINT, buttons: ['allow', 'decline'] };
  }
}
