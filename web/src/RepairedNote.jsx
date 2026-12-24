/**
 * A short warning on a chat card (task, issue, command, job, files…) whose block in Claude's reply had a problem with
 * its code fences (see splitReply in server/chatBlocks.js, which marks the message):
 * - `cutShort`: a longer fence inside the block probably ended it early, so it was acted on without the rest; `cutOff`
 *   is that rest, shown to look at.
 * - `repaired`: uneven fences, so the app guessed where the block ends.
 * Nothing for any other message.
 */
export function RepairedNote({ m }) {
  if (m?.unclosed) {
    return (
      <span className="msg-run-warning small repaired-note cut-short-note"
            title="Claude's reply ended inside this block, before its closing fence, so the command may be cut off. Ask Claude to send it again, complete, before running it.">
        This block may be cut off: the reply ended before it closed. Check it before using it; Claude was asked to resend it.
      </span>
    );
  }
  if (m?.cutShort) {
    return (
      <span className="msg-run-warning small repaired-note cut-short-note"
            title="The block was closed by a fence longer than the one that opened it, and more fence lines follow, so a longer fence written inside the block probably ended it early. Only the text before it was used. Ask Claude to write the block again with an outer fence longer than any fence inside it.">
        This block may have been cut short: a longer fence inside it ended it early. Check the text before using it.
        {m.cutOff ? (
          <details>
            <summary>The part that was cut off</summary>
            <pre className="unreadable-raw">{m.cutOff}</pre>
          </details>
        ) : null}
      </span>
    );
  }
  if (!m?.repaired) return null;
  return (
    <span className="msg-run-warning small repaired-note"
          title="Claude's block held a code block with a bare ``` fence, so its first ``` looked like the end. Branch Space took the block up to its last bare ``` before the next block instead. If the text looks cut off or has extra lines at the end, ask Claude to write it again with four backticks around it.">
      This block's code fences were uneven; check that its end is right.
    </span>
  );
}
