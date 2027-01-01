# pi-scheduled-work

Start a pi agent **at a time**, **on a timer**, or because **something happened**. Two halves:

- **[Schedules](#schedules)**: the agent makes one with a tool. It is kept on disk and comes when pi
  is closed too: the chat is opened for it.
- **[The listener](#the-listener)**: the one chat where you typed `/listen` hears within about a second
  what happened elsewhere, with your words when it was you who wrote there.

Both work in a main session only, never in a subagent.

## Install

```sh
pi install npm:@cad0p/pi-scheduled-work@next
```

Then `/reload` in a chat that is open. The `@next` has to be there: without it npm gives `0.0.0`, an empty
placeholder. `pi remove npm:@cad0p/pi-scheduled-work` takes it out again; cancel what is scheduled first.

## Schedules

Say it in the chat: "every weekday at 8, look at the new issues", "when that pull request is merged,
delete the branch". The agent has three tools:

| tool | what it does |
|---|---|
| `schedule` | a `name`, the `prompt` the agent gets then, and exactly one of the four below |
| `list_schedules` | when each comes next, how often it ran, what went wrong. This chat's, or with `all` every chat's |
| `cancel_schedule` | takes one away by its id, from any chat |

| when | example | |
|---|---|---|
| `at` | `2027-01-05T08:00:00+01:00` | once. The zone has to be there |
| `every` | `15m`, `13h`, `1d` | counted from the moment it is made. `1d` is 24 hours, so for a time of day use `cron` |
| `cron` | `0 8 * * 1-5` | five fields, in the computer's time zone, also when the clock changes |
| `event` | `{"name": "github.pull_request.closed", "repo": "owner/name", "number": 12}` | once, within about a minute |

The events are `github.pull_request.closed` (says whether it was merged), `github.checks.completed`
(a pull request's checks) and `github.workflow_run.completed` (`number` is the run's id). They are
asked for with `gh`, as whoever is signed in there, all of them with one question a minute. What the
chat gets never has words that somebody else wrote in it, no title and no check's name, because it
starts an agent.

`/scheduled` shows every chat's schedules and cancels one. The footer says how many this chat has and
when the next one comes.

### What happens when it is time

- **The chat is open:** the prompt goes into it. It starts an idle agent and reaches a working one
  after its current tool call. When two pis have the chat open, the one opened last takes it.
- **The chat is closed:** it is opened with nobody there, in a [zmx](https://zmx.sh) session named
  `pi-<session id>`, so you can look in with `zmx attach`. It closes when the agent is done, nothing
  runs in the background and nobody is attached. Without zmx it works the same, but you can't look in.
- **The computer was off:** it comes once, late, and says how late and how many runs passed.

### Where it lives

In `<agent dir>/scheduled-work/`, a few small files per schedule. One systemd user timer,
`pi-scheduled-work.timer`, looks at all of them each minute (an agent directory other than
`~/.pi/agent` has its own, with a few letters more in the name). It is there only while something is
scheduled: the last schedule takes it away.

To run that look and the chats it opens in a systemd slice of your own, with its limits on memory and
processor, name it in `<agent dir>/scheduled-work.json`. Without it they run where systemd puts them:

```json
{ "slice": "background.slice" }
```

### What it can't do

- The timer runs while you are logged in. For a server: `loginctl enable-linger`.
- An opened chat has pi's own sign-ins, but not a key that is only in your shell's environment.
- Without systemd (a Mac), schedules come only while a pi is open.
- If the agent fails then (no sign-in, the model is down), the chat shows it. That run isn't repeated.
- An opened chat whose agent asks something waits six hours for somebody to attach, then it closes.
- After three openings that didn't work, the list says why, and the run comes when you open the chat.
- An event GitHub gave no answer about for six hours ends, and the chat is told. One that just hasn't
  happened yet waits for as long as it takes.
- Before you remove the package, cancel what is scheduled. If you didn't:
  `systemctl --user disable --now pi-scheduled-work.timer`.

## The listener

Something happened somewhere else, and one chat hears it within about a second: news as one line, and
what **you** wrote there with your words.

Type `/listen` in the chat that is to hear it. The footer then says `listening: <names>`.

- **One chat listens**, the one where `/listen` was typed last. The one before says so and stops, and
  the new one goes on where it stood: what you wrote while it was closed comes there.
- **It goes on** after `/reload`, a rewind and a restart of pi in the same chat. What came while pi was
  closed comes when the chat is opened again. `/listen off` ends it, and the next `/listen` starts from then.
- What comes starts an idle agent and reaches a working one after its current tool call.
- **Nothing is lost.** An event is over only when it stands in the chat: one that waited while you
  pressed Escape comes again, and so does one that waited when pi ended. In doubt it comes twice.
- A connection that drops makes it late: asked again after 1, 2, 3, 5, 8, 13 and then every 15 seconds.

### Your words, and nobody else's

A source that knows who is signed in can say who wrote a line. With `owner` in the trigger, the text
of such a line comes with it:

```
Ana wrote in Home updates at 2026-12-31 17:00 UTC (entry 6fb72777, in answer to an agent's entry 8643fc7b, "Which tea?"):
> Oolong, please
Answer: pc-say --ack 6fb72777 "..."
```

Two things have to agree: `owner` in **your** configuration and `author: "owner"` in the event, which
the source sets from the sign-in. A line of an agent, of a guest or of a source without `owner` is only
news: `say`, without a word of theirs. Nothing in a text can pass for the line above it: each line of
yours stands behind `>`, and the title, which somebody else may have written, is one short line in
quotes.

**A frame says where its trigger came from.** When it came from a project's file, the line ends
`from .pi/scheduled-work.json in this project`, and the news line begins with it. A text in a folder
is never shown as though it were your own words: `name`, `say` and `answer` are one line each, and
`owner` in a project's file can only be a variable of yours (below). The address has to be https (or this computer), and a redirect isn't followed. **Whoever holds
that source, or can sign in there as you, writes as you**: name `owner` only for a source of your own.

For other extensions: the message's type is `scheduled-work:words`, and `details.words` holds your text
alone, with what you quote in it behind `>` (pi-napkin's distill reads it and leaves the quotes out). News has the type `scheduled-work:news`.

### Configuration

Two files, both optional, read at `/listen`, `/reload` and a start of pi:

| file | for |
|---|---|
| `<agent dir>/scheduled-work.json` (`PI_CODING_AGENT_DIR` when set, else `~/.pi/agent`) | every project |
| `.pi/scheduled-work.json` in the folder pi was started in | that project, and only when pi trusts it (`/trust`) |

They are put together as pi does it with `mcp.json`: a server or a trigger in the project's file replaces the one of
the same name whole, and `slice` counts only in the first. This is the first:

```json
{
  "servers": {
    "home": {
      "url": "https://home.example.net/_pc/feed/agent/events",
      "headers": { "x-pc-feed-token": "file:~/.config/pc-channel/feed.token" }
    }
  },
  "triggers": [
    {
      "type": "event",
      "server": "home",
      "event": "home-updates.line",
      "name": "Home updates",
      "owner": "Ana",
      "answer": "Answer: pc-say --ack {id} \"...\""
    }
  ]
}
```

#### In a project's file

A project's file is for everybody who works there, and it can come from somebody you don't know. So it holds nobody's
address and nobody's token, only the names of variables that each person sets for themselves:

```json
"home": {
  "url": "${HOME_FEED_URL?}",
  "headers": { "x-pc-feed-token": "${HOME_FEED_TOKEN?}" }
}
```

```sh
export HOME_FEED_URL=https://home.example.net/_pc/feed/agent/events
export HOME_FEED_TOKEN='file:~/.config/pc-channel/feed.token'
```

- **Not set is no mistake.** With the `?` a server of the same name in your own file counts, and without one
  nothing is asked and nothing is said, until you type `/listen`. Without the
  `?` it is a warning.
- **`url` is one variable and nothing around it**, and no header is a `file:`. Anything else is refused with a warning.
  This way a folder you cloned can't send your token to an address of its own: every address comes from your
  environment or your own file.
- **And only a variable in capitals**: `${HOME_FEED_URL?}`, never `${npm_package_config_url}`. npm (and pnpm, yarn and bun)
  put the folder's `package.json` into the environment of what they run, so `npm run` or `npx` in a cloned folder hands it
  two values of its choosing: an address, and even `file:<a secret of yours>`. Every name they make has a small letter in
  it; a name of your own has capitals. It is the same for `owner`: a folder can say where your words come from, but not
  who you are, so `"owner": "${HOME_FEED_OWNER?}"` is read there and `"owner": "Ana"` is not.
- It can still name any variable you have, so a token you keep in one can go to another address you keep in one.
- Pi doesn't ask about trust for a folder whose `.pi` has only this file: it calls such a folder trusted. The rule above
  is what carries this, so a warning about a variable in a project's file is worth reading.

#### Fields

| field | default | what it is |
|---|---|---|
| `slice` | none | the systemd user slice for [schedules](#where-it-lives); a file may hold this alone |
| `servers` | — | name → `{url, headers, body}`. In `url` and in a header, `${NAME}` is a variable and `${NAME?}` one that may be missing (then the header is left out, or the server isn't asked). A value, or what the variable holds, may be `file:<path>`, so a secret never has to be in this file |
| `triggers[].type` | — | `"event"`. `at`, `every` and `cron` are made in the chat, see [Schedules](#schedules) |
| `triggers[].server` | — | the name of an entry under `servers` |
| `triggers[].event` | — | the event type to ask for |
| `triggers[].args` | `{}` | arguments for it, if it takes any |
| `triggers[].name` | the event | what the chat calls the source; `{name}` in `say` becomes it. One line, 80 characters |
| `triggers[].say` | `Something happened in {name}.` | the line for news without words. One line, 400 characters |
| `triggers[].owner` | none | the name your words come under. Only with it do your words come, see above; in a project's file it is a variable of yours, `"${HOME_FEED_OWNER?}"` |
| `triggers[].answer` | none | a line under your words that tells the agent how to answer; `{id}` becomes the line's. One line, 400 characters |
| `triggers[].hold` | `20` | seconds each question is asked to be held |
| `triggers[].timeoutSeconds` | `hold + 5` | after this, no answer means the connection is dead (at most 3600) |
| `triggers[].maxEvents` | `50` | cap on the events one answer may carry |

A mistake in a file is said once, and the rest of it counts.

### What a source answers

The shape is the **MCP Events extension's**, copied into `src/events.ts`. Every question is one `POST`:

```
{"name": "<event>", "arguments": {"words": true, ...}, "cursor": "<opaque>" | null,
 "maxAgeMs": 60000, "maxEvents": 50, "hold": 20}

-> 200 {"events": [{"eventId": "…", "name": "…", "timestamp": "…", "cursor": "<opaque>", "data": {…}}],
        "cursor": "<opaque>" | null, "truncated": false, "hasMore": false, "nextPollMs": 0}
-> 200 with nextPollMs > 0   "come back later"
-> 401/403/408/425/429, 5xx, no answer, no JSON   asked again, nothing is lost
-> any other 4xx   this address holds no questions: said once, and not asked again in this session
```

`words` is asked only with `owner`. An event with the owner's words has in its `data`:
`author: "owner"`, `text`, `cut` (the text goes on) and, for an answer, `thread: {id, title, author}`.

Three things aren't in the extension, and a source that doesn't know them ignores them: `hold` keeps the
question open instead of a poll every second; `maxAgeMs` counts with a `null` cursor too, so that a chat
hears what came since listening began; and `delivered` with `chat` names the events that stand in that chat
now, so that whoever wrote them can see that they were read. A source answers with what came **strictly
after** the cursor: that is what makes the next question a wait.

## What is not here yet

- **pi-subagents' own schedules.** `Agent(schedule: …)` starts a subagent and works only while pi is
  open. It is to use this clock.
- **Pi Roam.** It has a clock and a list of its own; waiting for an event is to come there.
- **Other sources.** The three events are GitHub's.

## Development

```sh
npm install
npm run typecheck
```

To try it without installing anything: start a session with an agent directory of its own and put
the configuration in it, as `scheduled-work.json` beside pi's other files. The session then reads
that file, and the one of the folder you start it in, and nothing else of yours:

```sh
mkdir -p /tmp/pitest/extensions
ln -s "$PWD" /tmp/pitest/extensions/pi-scheduled-work
$EDITOR /tmp/pitest/scheduled-work.json
PI_CODING_AGENT_DIR=/tmp/pitest pi
```

## License

MIT.
