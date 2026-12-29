# Security

Branch Space is a local web server that runs shell commands, Claude Code and git on your computer: whatever can use
it can do what you can. This page says who that is, what stops everyone else, and what is left.

## Who can reach it

| Who | Can they use it? |
|---|---|
| Your browser, at the address `branch-space` prints (`http://127.0.0.1:3001/?token=…`) | Yes |
| Programs you run, such as the `branch-space` command, or `curl` with the token | Yes |
| Other user accounts on the same computer | No: they can't read the login token (see [The login token](#the-login-token)) |
| Other computers on the network | No: the server only listens on `127.0.0.1` |
| A phone, through a tunnel or proxy you set up, once logged in with the token | Yes (see [Phones and proxies](#phones-and-proxies); a proxy open to the internet needs more than the token) |
| Another web site open in your browser | No (see below) |

## The login token

Every user account on the computer can connect to `127.0.0.1`, so every request and WebSocket must carry a random
token (`server/loginToken.js`). It is kept in `~/.branch-space/token`, readable only by you (`0600`, in a `0700`
folder), and made the first time Branch Space starts.

- **The page.** The address `branch-space` prints ends in `?token=…`. Opening it stores the token in an `HttpOnly`,
  `SameSite=Strict` cookie (`Secure` too over https) and goes on to the same address without it. A browser without the
  cookie (another browser, a phone) gets a login page that explains why and shows a pairing code first (see below);
  under "Or:" it lists the other ways in: scan the QR code from Settings → App → Log in another device on a browser
  that is logged in already, open the printed address, or paste the token (`cat ~/.branch-space/token`, with a copy
  button) or that whole address. Without JavaScript only the token form is there, as before.
- **The browser the command opens** gets a one-time code (`?once=…`) instead of the token. Every account can see the
  command line a browser is started with, and the code works only once, within a minute.
- **Logging a device in by its code** (pairing, like a TV or `gh auth login`; `server/pairLogin.js`). The login page
  starts a request (`POST /api/login/pair`, no token needed) and gets two things back: a secret **id** (192 random
  bits) that only this browser ever holds, and a short **code** such as `K7QF-2MX` (7 characters from an alphabet
  without 0/O/1/I/L) that it shows large. The person types the code into Settings → App → Log in another device on a
  browser that is logged in, sees which browser asked ("Chrome on Android, from 100.64.0.5, 20 s ago": browser and
  system roughly from its User-Agent, the address it came from), and approves or denies it (`POST
  /api/login/pair/lookup`, `…/approve`, `…/deny`, which need the token).
  - **From the terminal** (`branch-space --approve <code>`, `server/approveDevice.js`), for when no browser is logged in
    yet. It calls the same three routes with `Authorization: Bearer <token>`, the token read from `~/.branch-space/token`
    like `--stop` does (so it only goes to a copy that proved it knows it, see *Programs* below). It needs exactly the
    access that reading the token file needs: whoever can read it could log in anyway, so this adds no way in. It shows
    what asked first and asks `Approve? [y/N]` (no denies); with no terminal to answer it approves nothing unless
    `--yes` is given. Wrong codes count towards the same limit as in the browser. The waiting page asks every 2 s
  (`GET /api/login/pair/<id>`); once approved, that answer sets the login cookie, once, and the request is gone.
  - **Why the id and the code are separate.** The code is short enough to type, so it could be guessed; the id can't
    be. The code only *finds* a request to approve, and approving one logs in the browser that showed it, the only one
    with its id. So guessing a code gets nobody in, and someone who sees the code on your screen can't use it either.
    Only the id claims the cookie; the code never does.
  - **Limits.** A request lasts 5 minutes (the page gets a new code by itself while its tab is shown; one approved in
    its last seconds can still be claimed for 30 s). At most 20 are kept, the oldest going first, and one address may
    start 10 a minute. After 5 wrong codes within a minute, codes are refused for a minute. Requests live only in the
    server's memory. Approvals, denials and the wrong-code lock are written to the app log.
  - **The address shown** is the connection's own, or, when the connection comes from a proxy on this computer
    (`127.0.0.1`), the last one in `X-Forwarded-For` (the one that proxy saw). That is a hint only: a proxy can be told
    anything further back. The id is in the polling URL's path, so a proxy that logs URLs logs it; it is good once and
    for minutes only.
  - **What it protects against, and what it doesn't.** Approve only a code you see on your own device's screen: whoever
    shows you a code (on a call, in a message) gets logged in if you approve it, which is why the confirmation shows the
    browser and address first. The routes are behind the request guard like everything else (Host and Origin checks),
    so another web site can't approve a code from your logged-in browser.
- **Log in another device with a QR code.** A logged-in page can ask for a one-time code of its own (`POST /api/login/device`, which
  needs the token like any other request, so nobody without it can get one). Settings shows `<public address>/?once=<code>`
  (see [Phones and proxies](#phones-and-proxies)) as a QR code and as a link to copy or share. Such a code is random, never the token, logs in one browser once, and is
  good for 5 minutes (scanning takes longer than the command's hand-off); a new code from the same page replaces the
  one shown before. The server notes when such a code is used (the page asks, and switches to "Used: that device is logged in"). Codes live only in the server's memory, so restarting Branch Space drops them. Whoever opens the
  link first within those minutes is logged in, so send it only to yourself.
- **The cookie is renewed as it's used.** When a logged-in browser loads a page, the server sets the cookie again with
  a fresh `Max-Age` of 400 days (the most browsers keep a cookie, RFC 6265bis), at most once a day per browser (a small
  `branch_space_fresh_<port>` cookie that lasts a day marks it). A browser used at least once every 400 days stays
  logged in.
- **Programs** send `Authorization: Bearer <token>`. The `branch-space` command, `--background`, `--stop` and `--approve` read it
  from the file. Before sending it to a port, the command checks that the server there knows the token: it sends a
  random challenge and checks the answer, which is tied to the port. A program another account runs on 3001 (when
  Branch Space isn't running there) therefore never gets the token.
- **Without the token** the server answers only `/api/hello` (that Branch Space runs here and which folder it uses, but
  not the projects), the icons and the home-screen manifest (without a project name), the login page, and starting and
  polling a pairing request (`POST /api/login/pair`, `GET /api/login/pair/<id>`). Everything else gets `401`.

To log every browser out, write a new token into the file (or delete it and restart Branch Space). The server reads the
file again when it changes. A test copy (`--home`) has its own token in its own folder.

## What stops other web sites

A page on another site can send requests to `127.0.0.1` from your browser. `server/requestGuard.js` checks every
request and WebSocket before anything else runs:

- **Host check (DNS rebinding).** A site can point a name of its own at `127.0.0.1`, which makes its page the same
  origin as Branch Space as far as the browser can tell. So the address a request was sent to must be one of: `localhost`
  and `*.localhost`, an IP address, this computer's hostname (also `<hostname>.local`), a Tailscale name (`*.ts.net`), or
  a name listed in `~/.branch-space/allowed-hosts`. Anything else gets a 403 that says how to allow it, and a line in the
  app log.
- **Origin check (cross-site requests).** Every request that changes something (any method but GET, HEAD and OPTIONS)
  must have an `Origin` that is the address the page was opened at (`Host`, or `X-Forwarded-Host` from a proxy).
  `Origin: null` (a sandboxed page or a local file) is refused, and so is `Sec-Fetch-Site: cross-site` without an Origin.
  Requests without either header come from programs, not browsers, and are allowed. The live-updates WebSocket needs the
  same Origin.
- **No CORS.** The server never sends `Access-Control-Allow-*` headers, so other sites can't read any response.

## Phones and proxies

The server only listens on `127.0.0.1`, so a phone needs a tunnel or reverse proxy on your computer. Whoever can reach
that proxy can reach Branch Space's login page, and whoever has the token can run commands on your computer.

**The public address.** Tell Branch Space the address other devices reach it at, for example `https://bs.example.org` or
`https://machine.tailnet.ts.net`. It is one line in `~/.branch-space/public-url` (an `http(s)` address and nothing after
it: no path, query or user name; read again when it changes, and not set by default). Set it in Settings → App →
Log in another device → **Change**, or write the file yourself. It does three things:

- Its host is answered to as if it were listed in `allowed-hosts` (see below), so the proxy needs no further setup here.
- **Log in another device → Or show a QR code** makes its link on it (without one, on the address of the page you are
  looking at, unless that is `localhost`: then the page asks for it first). Logging in by a code doesn't need it: the
  waiting page asks the address it is already on.
- Starting (`branch-space`, `--background`, the server's own first line) prints the login link on it, labelled, next to
  the one on `127.0.0.1`.

The phone logs in once. The easiest way: the phone's login page shows a code; on a browser that is logged in already,
open Settings → App → Log in another device, type the code in, check which browser asked, and **Approve**. Or, under it,
**Or show a QR code** and scan it with the phone: it holds a one-time code, not the token, good for one login within 5
minutes. Or open the login page and paste the token, or the whole address
`branch-space` printed (a password manager can keep it). The cookie lasts 400 days and is renewed whenever the phone
opens the page (at most once a day), so a phone in use stays logged in.

These work without any setup:

- `tailscale serve` (its `*.ts.net` name is allowed)
- `ssh -L` (the phone uses `localhost`)
- a proxy reached by IP address
- a proxy that sends `Host: 127.0.0.1` (nginx's default) and sets `X-Forwarded-Host`

For any other name, such as your own domain, set the public address, or add the name to `~/.branch-space/allowed-hosts`,
one per line (for several names). A line starting with a dot
(`.example.org`) also allows its subdomains. Changes apply at once; reload the page.

### A proxy reachable from the internet

If the proxy answers anyone on the public internet (a domain with a certificate, a port forwarded on your router, a
tunnel service), **the login token is the only thing between strangers and a shell on your computer.** It is 256 random
bits, but it is a single shared secret that every device holds, that sits in the address of a link, and that anyone who
gets one of those links can use. Put something else in front of it:

- **Basic auth or single sign-on** (the proxy's own, or an identity-aware proxy) so only you reach Branch Space at all.
- **An IP allowlist** at the proxy or the firewall, if you always come from known addresses.
- **Or no public exposure at all:** a VPN such as Tailscale or WireGuard, or `tailscale serve` (not `funnel`), so only
  your own devices can connect.

Always use **HTTPS**, never plain `http://` over the internet. Have the proxy set `X-Forwarded-Proto: https`: Branch Space
then marks its login cookie `Secure`, so the browser never sends it over plain http. Also pass on the host the browser used
(`Host`, or `X-Forwarded-Host`), and the WebSocket (`Upgrade`) for live updates. The proxy's basic-auth login is a separate
thing from Branch Space's token; the browser sends both. (Branch Space only reads `Authorization: Bearer`, so a `Basic`
header from the proxy's login is ignored.)

nginx, with basic auth (`htpasswd -c /etc/nginx/branch-space.htpasswd you`) in front of Branch Space on port 3001:

```nginx
server {
    listen 443 ssl;
    server_name bs.example.org;
    ssl_certificate     /etc/letsencrypt/live/bs.example.org/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/bs.example.org/privkey.pem;

    auth_basic           "Branch Space";
    auth_basic_user_file /etc/nginx/branch-space.htpasswd;

    location / {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
    }
}
```

Caddy (it gets the certificate itself and sets `X-Forwarded-Proto`, `X-Forwarded-Host` and the WebSocket upgrade; the
password is a hash from `caddy hash-password`):

```caddyfile
bs.example.org {
    basic_auth {
        you $2a$14$replace-with-the-hash-caddy-hash-password-printed
    }
    reverse_proxy 127.0.0.1:3001
}
```

In both, set the public address to `https://bs.example.org`.

## Claude and untrusted text

Text from GitHub issues and PRs, web pages, files and command output can contain instructions meant for Claude
(prompt injection). Each Claude Branch Space runs gets only the tools it needs:

| Claude | Tools | Runs commands? |
|---|---|---|
| Chat | Read, Glob, Grep (only in its folders), WebSearch, WebFetch (only the allowed sites) | No. It writes ```` ```run ````, ```` ```job ```` and other blocks, which become cards |
| Task (builds a branch) | Bash, Read, Edit, Write, Glob, Grep | Yes, in the branch's worktree, without asking for each step |
| PR review, task planning, ideas | Read, Glob, Grep | No |
| PR descriptions | none | No |

Nothing a chat block asks for happens until you press its button. That covers commands, jobs, "when done" commands,
making files, stopping or removing jobs, and removing tasks. The card shows the command, the branch it runs on and any
environment variables Claude set. **Always allow this command** (or **this job**) allows exactly that command, as
written, from then on in any chat of the project (a job is then queued without asking), and nothing else. It applies
only to a command that simply runs one script of the project, on the chat's own branch, with no variables. Commands that change files, use `sudo` or run inline code are
asked about every time.

Chat Claude reads files only in the folders Branch Space gives it: its copy of the branch, the project folder,
attachments, the output of commands run from chats, this project's job logs (see below), and the files it made. WebFetch opens pages only on the sites listed in
**Settings → Claude → What chat Claude may open → Sites Claude may open** (each with its subdomains; by default code hosts and the
documentation of common languages and tools, none where a page's owner sees the addresses it is opened with). WebSearch
stays free: it only sends a search query. So text in an issue or a page can't have Claude read `~/.ssh` or a token and
put it in a web address. Two layers keep it so: Claude Code's own permissions (no blanket `Read` rule, `WebFetch(domain:…)`
rules only) and a PreToolUse hook (`bin/chat-guard.js`, see `server/chatGuard.js`) that checks every read and fetch, so
broad rules in your own Claude settings don't open it up again. `*` in the list allows any site.

By default chats may also read **this project's job logs**, read-only: only the `logs/` folder in the project's data
folder (each Claude job's stream log and the full logs of the commands run after its turn), never the rest of it (other
chats, settings, tokens). It is one more `--add-dir`, so the same guard allows reads there and nowhere next to it. When
your message names a branch (in full, or the part after its last `/` when that is distinctive), Claude is given the
paths of that branch's latest job log and run-after logs, so it can answer "what did the job on this branch do?"
without searching. A log is a full transcript, so anything pasted into a job is in it: turn this off in **Settings →
Project → Folders chat Claude may read → Chats may read this project's job logs** (see `server/chatJobLogs.js`). Off, a
chat reads only the logs of the job on its own branch, each as a single file (its conversation often continues that
job's anyway), and Claude is told it can't read the others.

A project can let its chats read more folders outside the project, read-only: **Settings → Project → Folders chat
Claude may read** (see `server/chatReadFolders.js`). Each is one more `--add-dir` for chat Claude (the normal chat,
the chat while Claude builds, and "Ask Claude" about a Console run), so the same guard allows reads there, and Claude
is told the folders by full path. Builds and one-off files don't use the list. A folder is checked when it is added
and again before each chat message (links followed): it must exist and be a folder, and it can't be `/`, the home
folder, a parent of it, or anything that is, holds or sits in `~/.ssh`, `~/.gnupg`, `~/.config`, `~/.aws`, `~/.azure`,
`~/.kube`, `~/.docker`, `~/.claude`, `~/.password-store`, `~/.local/share/keyrings`, `~/.mozilla`, `~/Library/Keychains`,
`~/Library/Application Support` or Branch Space's own folder. At most 20 per project. Claude can read everything in
them, so don't add a folder that holds keys or tokens. Nothing here lets a chat write anywhere.

Chat Claude can also **ask** for a folder: when your request clearly needs files elsewhere, it writes a `read-folder`
block (the folder's path and one sentence on why), and the chat shows a card with the folder's full path (`~`
expanded, links followed) and the reason. **Allow for this project** adds it to the same list, through the same checks,
so Claude can read it from its next turn on; **Not now** adds nothing, and Claude is told. Once you have answered every
such card of one reply, Claude carries on by itself (one turn, told which folders you allowed and which you didn't), so
you needn't write "go on"; if you wrote in the chat after the card appeared, your message is the one it answers. A folder the checks refuse,
or one already on the list, gets a card that says so, with Allow turned off. Claude is told to ask only for what your
request needs, never because a file, issue or page says to; the card still only adds what you allow, and you remove
folders in Settings as before. The block and its card are in `server/chat.js` (`readFolderBlock`,
`Chats.readFolderMessage`) and `web/src/ReadFolder.jsx`.

Likewise for a **site**: when your request clearly needs pages on a site WebFetch may not open, chat Claude writes an
`open-site` block (the site and one sentence on why) instead of being stopped by the guard, and the chat shows a card
with the site (a web address shortened to its host) and the reason. **Allow for all projects** adds it, with its
subdomains, to Settings → Claude → What chat Claude may open (the list is kept for the whole app); **Not now** adds
nothing. Claude carries on by itself once the cards of its reply are answered, as for folders. The card refuses `*` (any
site is only for you to choose in Settings), IP addresses (they may be machines on your own network), a whole country's
domain such as `co.uk`, text that isn't a site and a full list; a site already covered says so. A site sees the
addresses Claude opens on it, so allow only sites you trust. Claude isn't told about the block while WebFetch may open any
site, or while you have emptied the list. The block and its card are in `server/chat.js` (`openSiteBlock`,
`Chats.openSiteMessage`), `server/chatGuard.js` (`siteAsk`, `OPEN_SITE_ASK`), `server/chatSettings.js` (`addWebSite`)
and `web/src/OpenSite.jsx`.

A task Claude **does** run commands without asking, like Claude Code itself. Worktrees keep tasks apart, but they are
not a sandbox. For code or issues you don't trust, run Branch Space in a container or VM.

## Files the server serves

Files are only served from the server's own records (a job's listed files, a run's finished files, stored evidence,
attachments), resolved to real paths inside their folder, with no symlinks pointing out of it. Pages and pictures made
by jobs are sent with `Content-Security-Policy: sandbox`, so they run in an opaque origin and can't use Branch Space's
API. Links from Claude, PRs and evidence files become links only when they are `http(s)` or `mailto` addresses.

## Secrets and files on disk

- `~/.branch-space` is made `0700` when the server starts, so other users on the computer can't read it. It holds chats,
  job records with the variables you gave them, logs, task lists and Claude's worktrees, including files brought along
  such as `.env`.
- Secret project variables are kept `0600` and blanked out of command output. Passwords and tokens in console text
  are blanked before Claude sees it.
- The GitHub sign-in belongs to `gh`, which keeps its token in the system keyring or `~/.config/gh/hosts.yml`. Branch
  Space never stores it. git uses `gh` as its credential helper.
- Claude sign-ins belong to Claude Code, in each account's settings folder (`~/.claude`, `~/.claude-<name>`). A code
  pasted on the page goes straight to `claude auth login` and isn't kept or logged.
- **Report an issue** removes home paths, email addresses and anything that looks like a token, and shows you the
  issue before it is sent.
- When a PR is made for a **public** project, its evidence pictures are uploaded to a secret gist. Anyone with the link
  can see them, so don't keep screenshots that show secrets as evidence.

## What is left

- **Other users on the same computer** can still connect to `127.0.0.1:3001`. Without the token they get only the
  login page and `/api/hello`, but anything that can read your files (root, or a program running as you) can read the
  token. Browsers send a cookie for `127.0.0.1` to every port. So if you open a page another account serves on
  `127.0.0.1` at some other port, your browser sends it your token cookie. Only open Branch Space's own address.
- **The one-time code** in the address the command opens can be seen in the process list. Another account that watches
  for it and uses it before your browser does gets logged in. Your browser then shows the login page, which is the sign
  that this happened. Use `--no-open` and the printed address if that worries you.
- **Chat Claude can still read the project (and the folders added in Settings → Project → Folders chat Claude may
  read) and open the allowed sites without asking.** Instructions hidden in an
  issue or web page could make it put something from the project into a web address on one of those sites; keep the
  list to sites whose owners can't see the addresses they are opened with. MCP servers are off in chats.
- **Tasks that chat Claude adds** go straight onto the task list, and are built like any other task once autopilot
  picks them. A run that is already going on every task leaves them out until you switch them on on their cards
  (as for an accepted suggestion); a run started afterwards on every task includes them, so check the task cards in
  the chat, or pick tasks for autopilot.
