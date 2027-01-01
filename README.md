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

A source that knows who is signed in can say who wrote a line. With `owner` on the server, the text
of such a line comes with it:

```
Ana wrote in Home updates at 2026-12-31 17:00 UTC (entry 6fb72777, in answer to an agent's entry 8643fc7b, "Which tea?"):
> Oolong, please
Answer: pc-say --ack 6fb72777 "..."
```

Two things have to agree: `owner` on **your** server and `author: "owner"` in the event, which
the source sets from the sign-in. A line of an agent, of a guest or of a server without `owner` is only
news: `say`, without a word of theirs. Nothing in a text can pass for the line above it: each line of
yours stands behind `>`, and the title, which somebody else may have written, is one short line in
quotes.

**A frame says where its trigger came from.** When it came from a project's file, the line ends
`from .pi/scheduled-work.json in this project`, and the news line begins with it. A text in a folder
is never shown as though it were your own words: `name`, `say` and `answer` are one line each and
without an escape or a bidi mark, an `answer` never stands behind `>`, and one from a project's file
is labelled `The answer line of .pi/scheduled-work.json:`. `owner` is said on the server, and only
your own file has a server (below). The address has to be https (or this computer), and a redirect isn't followed. **Whoever holds
that source, or can sign in there as you, writes as you**: name `owner` only for a source of your own.

For other extensions: the message's type is `scheduled-work:words`, and `details.words` holds your text
alone, with what you quote in it behind `>` (pi-napkin's distill reads it and leaves the quotes out). News has the type `scheduled-work:news`.

### Configuration

Two files, both optional, read at `/listen`, `/reload` and a start of pi:

| file | for |
|---|---|
| `<agent dir>/scheduled-work.json` (`PI_CODING_AGENT_DIR` when set, else `~/.pi/agent`) | every project |
| `.pi/scheduled-work.json` in the folder pi was started in | that project, and only when pi trusts it (`/trust`) |

They are put together as pi does it with `mcp.json`: a trigger in the project's file replaces the one of
the same name whole; `servers`, `slice` and `owner` count only in yours. This is yours:

```json
{
  "servers": {
    "home": {
      "url": "https://home.example.net/_pc/feed/agent/events",
      "headers": { "x-pc-feed-token": "file:~/.config/pc-channel/feed.token" },
      "owner": "Ana"
    }
  },
  "triggers": [
    {
      "type": "event",
      "server": "home",
      "event": "home-updates.line",
      "name": "Home updates",
      "answer": "Answer: pc-say --ack {id} \"...\""
    }
  ]
}
```

#### In a project's file

A project's file is for everybody who works there, and it can come from somebody you don't know. It holds no address,
no token and no name: it says what to watch, and **one of your own servers** does the rest.

```json
{
  "triggers": [
    { "type": "event", "server": "home", "event": "home-updates.line", "name": "Home updates",
      "say": "Something was written in Home updates" }
  ]
}
```

**A helper writes this once in their own `~/.pi/agent/scheduled-work.json`** - where their feed is, where their token
is, and the name lines are shown under - and then types `/listen`:

```json
{ "servers": { "home": {
    "url": "https://home.<alias>.piercloud.net/_pc/feed/agent/events",
    "headers": { "x-pc-feed-token": "file:~/.config/pc-channel/feed.token" },
    "owner": "Their Name" } } }
```

- **A `servers` block in a project's file is refused with a warning**, and so is `owner` on its trigger. Why is worth
  knowing: an address written there would be a stranger's address, and one written as a *variable* was no better - whoever
  starts pi decides the environment, and npm, pnpm, yarn and bun put the folder's `package.json` and `.npmrc` into it
  (`npm run` there can set any variable it likes, including `npm_package_config_url` and even `EDITOR`). So an address
  and a name come from a file no folder can write.
- **`say` and `answer` are yours to say.** A trigger of your own file with the same name keeps them: a project's
  file brings the trigger, yours brings the lines for it, and the same event still comes once.
- **Not set is no mistake.** A server of yours that waits for a variable that isn't set leaves its trigger quiet, and
  `/listen` says which variable it waits for. Nothing is asked until somebody types `/listen`.
- Pi doesn't ask about trust for a folder whose `.pi` has only this file: it calls such a folder trusted. That is why the
  rule above is what carries this, and why it names nothing.

#### Fields

| field | default | what it is |
|---|---|---|
| `slice` | none | the systemd user slice for [schedules](#where-it-lives); a file may hold this alone |
| `servers` | — | **your own file only.** name → `{url, headers, body, owner}`. In `url` and in a header, `${NAME}` is a variable of pi's environment and `${NAME?}` one that may be missing (then the header is left out, or the server isn't asked); a variable is filled by whatever started pi, so a literal address or `file:<path>` is the one no folder can change. A value, or what the variable holds, may be `file:<path>`, so a secret never has to be in this file |
| `triggers[].type` | — | `"event"`. `at`, `every` and `cron` are made in the chat, see [Schedules](#schedules) |
| `triggers[].server` | — | the name of an entry under `servers` |
| `triggers[].event` | — | the event type to ask for |
| `triggers[].args` | `{}` | arguments for it, if it takes any |
| `triggers[].name` | the event | what the chat calls the source; `{name}` in `say` becomes it. One line, 80 characters |
| `triggers[].say` | `Something happened in {name}.` | the line for news without words. One line, 400 characters; your own file's wins over a project's |
| `servers[].owner` | none | the name your words come under, one line. Only with it do your words come, see above; it is read only in your own file, and a server that brings somebody's words is https (or this computer) |
| `triggers[].owner` | none | not read any more: say it on the server. A file that still has one is told so and its words don't come |
| `triggers[].answer` | none | a line under your words that tells the agent how to answer; `{id}` becomes the line's. One line, 400 characters, and your own file's wins over a project's; one out of a project's file is labelled with that file |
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

## The piercloud's own feed, on a slice (Pi Roam and pi side by side)

A piercloud runs `pc-feed`, whose agents' door is a unix socket (`/run/pc-feed/agent.sock`): the kernel names the
caller, an agent runs on the slice needs no token, and the door holds an `events` question open exactly as an MCP
Events server does. `src/feed.mjs` is that question and the three answers — answered, refused, dead — and nothing else:
it knows no person, no chat and no address of anyone's (the caller names the door).

It is the twin of `src/source.ts`, which asks the same question over an address with a token, and it is **shared** as
`src/github.mjs` is: Pi Roam's Automations plugin carries a byte-for-byte copy, so a line of yours that a chat on the
web listens to and a line your terminal listens to go through one file. Change it here.

Whether an event carries your own words is `src/words.mjs`' question (`wordsIn`), and the sentence a chat is given is
`framed` there: also one file, also shared.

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
