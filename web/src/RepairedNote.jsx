/**
 * A short warning on a chat card (task, issue, command, job, files…) whose block in Claude's reply had uneven code
 * fences, so the app guessed where it ends (see splitReply in server/chatBlocks.js, which marks the message `repaired`).
 * Nothing for any other message.
 */
export function RepairedNote({ m }) {
  if (!m?.repaired) return null;
  return (
    <span className="msg-run-warning small repaired-note"
          title="Claude's block held a code block with a bare ``` fence, so its first ``` looked like the end. Branch Space took the block up to its last bare ``` before the next block instead. If the text looks cut off or has extra lines at the end, ask Claude to write it again with four backticks around it.">
      This block's code fences were uneven; check that its end is right.
    </span>
  );
}
