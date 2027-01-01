# Changelog

## Unreleased

- **`src/feed.mjs`**: one `events` question to a piercloud's feed over its agents' socket (the kernel names the caller,
  so a slice's agent needs no token), and the three answers — answered, refused, dead — with the same meaning as
  `src/source.ts`' over an address. Shared with Pi Roam's Automations plugin as `src/github.mjs` is.
- **A project can have its own file**, `.pi/scheduled-work.json`, beside `<agent dir>/scheduled-work.json`; the two are
  put together as pi does it with `mcp.json`. It counts only in a trusted project, and it can't hold an address or name
  a file of yours: a server's `url` there is one variable, so no token goes where a cloned folder says.
- `${NAME}` and `${NAME?}` in a server's `url` and headers, as in `mcp.json`. With the `?` a variable that isn't set is
  no mistake. A variable may hold `file:<path>`. **`env:<NAME>` is gone**: write `${NAME}`.
- `/listen` says which host each source is at, and a chat that listens says so when nothing is left to listen to.
- `pi -p` no longer takes a schedule that is due: it would have ended with it.
- **The listener starts with `/listen`**, in one chat, and goes on there after a reload, a rewind and a restart;
  `/listen off` ends it. Before, every open chat listened. A configuration alone starts nothing any more.
- **Your words come with the event** from a source that knows your sign-in, with `owner` in the trigger. They are marked
  as yours (`scheduled-work:words`), so that pi-napkin's distill counts them as typed. Everything else stays a line.
- A line that waited while Escape was pressed comes again; `/reload` no longer says the last line twice.
- `repeatAfterMinutes` and `maxAgeMs` are gone: nothing is repeated, and the chat asks from where it was.
- All waits on GitHub are one question a minute, instead of one each.
- What can be waited for is a file of its own, `src/github.mjs`, for a server that is always up to use too. There a
  wait is looked at within seconds: `gh event listen` rings, for three pull requests at once at most, and every wait is
  still looked at each minute. Schedules of the CLI keep their minute.
- A wait that ends without an answer from GitHub says so in one fixed sentence, without gh's own words.

## 0.0.1-20261228.0

- Schedules: `schedule`, `list_schedules` and `cancel_schedule` start this chat's agent at a time, on
  a timer (`every`, `cron`), or when a pull request closes, its checks finish or a workflow run ends.
- They come when pi is closed: a systemd user timer opens the chat in zmx, and it closes itself when
  the agent is done and nobody is attached.
- A run missed while the computer was off comes once, late, and says how many passed.
- `slice` in `scheduled-work.json` puts the timer's look and the chats it opens in a systemd slice.
- `/scheduled` lists every chat's schedules and cancels one; the footer says when the next one comes.

## 0.0.1-20261225.0

- The listener: an open main session holds one question at a source and puts one line in the chat
  when the answer is yes. Configuration is `<agent dir>/scheduled-work.json`; the package holds no
  address, no token and no words of anyone's.
- One wake per unread state, one repeat after `repeatAfterMinutes`, and nothing after that: a line
  still unread is a person's to see on the screen that already says so.
- A drop is a pause, not an error: 1, 2, 3, 5, 8, 13, 15 seconds, and the place is never moved by a
  failure. A door that holds no questions is said once and never asked again.
- Subagents never listen (`subagents:role`), so a child cannot wake its parent.
