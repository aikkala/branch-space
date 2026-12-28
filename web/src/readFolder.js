// What the chat card for a folder Claude asked to read says (server: Chats.readFolderMessage, role 'read-folder'), in
// each state: waiting for the person ('asking'), added to the project's list ('added'), not wanted ('declined'), not
// possible ('refused': missing, not a folder, /, the home folder, a secret folder or Branch Space's own, list full) or
// on the list already ('already').

/** Where the person sees and removes the folders chats may read. */
export const READ_FOLDERS_SETTING = 'Settings → Project → Folders chat Claude may read';

/** Hover text of "Allow for this project". */
export const ALLOW_HINT = `Add this folder to ${READ_FOLDERS_SETTING}. This project's chats may then read it (read-only), not in Claude's current reply: once you have answered its cards, Claude carries on by itself (unless you have written since). Remove it there any time.`;

/** Hover text of "Not now". */
export const DECLINE_HINT = 'Leave it out. Claude is told and carries on without it (by itself once you have answered its cards, unless you have written since), and won\'t ask for it again unless you bring it up.';

/**
 * The card's label, tone ('' | 'off' | 'failed'), its hover text and the buttons it shows (`allow`, `decline`), with
 * `allowOff`: why Allow is there but can't be pressed, for message `m`.
 */
export function readFolderCard(m) {
  switch (m.status) {
    case 'added':
      return { label: 'Added: this project’s chats may read this folder', tone: '', hint: `Claude can read it (read-only) from its next reply on. Remove it in ${READ_FOLDERS_SETTING}.`, buttons: [] };
    case 'declined':
      return { label: 'You chose not to allow this folder', tone: 'off', hint: 'Nothing was added. You can still add it yourself in ' + READ_FOLDERS_SETTING + '.', buttons: [] };
    case 'already':
      return { label: 'Claude asked to read a folder this project’s chats may read already', tone: 'off', hint: `It is in ${READ_FOLDERS_SETTING}${m.holder ? ` (inside ${m.holder})` : ''}.`, buttons: [], already: true };
    case 'refused':
      return { label: 'Claude asked to read a folder that can’t be allowed', tone: 'failed', hint: m.reason ?? '', buttons: ['allow'], allowOff: m.reason || 'This folder can’t be allowed' };
    default:
      return { label: 'Claude asks to read a folder outside the project', tone: '', hint: `Read-only, for this project's chats. ${ALLOW_HINT}`, buttons: ['allow', 'decline'] };
  }
}
