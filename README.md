# pi-scheduled-work

Start a pi agent **at a time**, **on a timer**, or because **something happened**. Two halves:

- **[Schedules](#schedules)**: the agent makes one with a tool. It is kept on disk and comes when pi
  is closed too: the chat is opened for it.
- **[The listener](#the-listener)**: an open session holds one question at a source that can say
  "there is news, now", and gets one line in the chat when the answer is yes.

Both work in a main session only, never in a subagent.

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

### What it does, in one paragraph

The configuration names **servers** (where a source is, and how to authenticate to it) and
**triggers** (what starts an agent). A trigger of type `event` names a server and an event type. On
every session start — in a **main** session only, never in a subagent — the extension asks that
server an `events/poll` held open for about twenty seconds and asks again for as long as the
session is open. When events arrive it puts **one line** in the chat, and that is all: the line
carries no words of anyone's, no ids and no authority — whatever is new is read by the tool the line
names. A drop makes a line late and never lost (the places asked about only move forward, and a
failure never moves one); the pause after a failure grows 1, 2, 3, 5, 8, 13, 15 seconds. If nothing
newer follows for `repeatAfterMinutes`, the same line is said once more and never a third time.

### Configuration

`<agent dir>/scheduled-work.json` — the same directory pi-background-work keeps its own
`background-work.json` in (`PI_CODING_AGENT_DIR` when set, else `~/.pi/agent`). No file, no
listener.

```json
{
  "servers": {
    "somewhere": {
      "url": "https://the.door/agents/events",
      "headers": { "x-some-token": "file:~/.config/some-tool/token" },
      "body": {}
    }
  },
  "triggers": [
    {
      "type": "event",
      "server": "somewhere",
      "event": "somewhere.line",
      "name": "Somewhere",
      "say": "Someone wrote in {name}, run the tool that reads it",
      "hold": 20,
      "repeatAfterMinutes": 5
    }
  ]
}
```

| field | default | what it is |
|---|---|---|
| `slice` | none | the systemd user slice for [schedules](#where-it-lives); a file may hold this alone |
| `servers` | — | name → `{url, headers, body}`. A header's value may be `file:<path>` or `env:<NAME>`, so a secret never has to be in this file |
| `triggers[].type` | — | `"event"`. `at`, `every` and `cron` are refused with one line each: those are made in the chat, see [Schedules](#schedules) |
| `triggers[].server` | — | the name of an entry under `servers` |
| `triggers[].event` | — | the event type to subscribe to |
| `triggers[].args` | `{}` | subscription arguments, if the event type takes any |
| `triggers[].name` | the event | what the chat and the transcript call it; `{name}` in `say` becomes it |
| `triggers[].say` | `Something happened in {name}.` | the line put in the chat. It should say what to do, not what happened |
| `triggers[].hold` | `20` | seconds each question is asked to be held |
| `triggers[].timeoutSeconds` | `hold + 5` | after this, no answer means the line is dead (at most 3600) |
| `triggers[].repeatAfterMinutes` | `5` | how long without anything newer before the same line is said once more |
| `triggers[].maxAgeMs` | `60000` | how far back "now" reaches for the first question, so a line written just before pi opened is heard |
| `triggers[].maxEvents` | `50` | cap on the events one answer may carry |

A config that is wrong says why, once, and does nothing else: every failure is a warning beside the
rest of the file and never a throw, because a listener a typo can crash would take the session's
start with it.

### The event shape, and the protocol

The shape is the **MCP Events extension's**, copied field for field into `src/events.ts`
(`{eventId, name, timestamp, data}` per occurrence; a result with `cursor`, `truncated`,
`hasMore`, `nextPollMs`). One occurrence's `eventId` is stable, so **the same event twice is
dropped**. A `cursor` is a subscription position and is **opaque**: this package never reads
inside one, and `null` means "now".

Every question is one `POST` to the server's `url`:

```
{"name": "<event>", "arguments": {...}, "cursor": "<opaque>" | null,
 "maxAgeMs": 60000, "maxEvents": 50, "hold": 20}

-> 200 {"events": [{"eventId": "…", "name": "…", "timestamp": "…", "data": {…}}],
        "cursor": "<opaque>" | null, "truncated": false, "hasMore": false, "nextPollMs": 0}
-> 200 with nextPollMs > 0   "come back later" (the door is at its own capacity, or is not ready)
-> 4xx other than 401/403/408/425/429   this address does not hold questions: said once, and that
                                        trigger stops for the session
-> 401/403/408/425/429, a 5xx, a timeout, an unreadable secret, a body that is not JSON
                             a dead line: retried with the growing pause, and nothing is lost
```

**`hold` is a deliberate deviation:** the extension's own poll has no "hold this question open",
because a client polls. A laptop on a phone hotspot polling every second is a second of radio every
second, so the door is asked to hold — and a door that does not know the word ignores it, which is a
poll exactly as the extension describes. `nextPollMs` is the other, smaller one: required upstream,
optional here, because a door that held the question has no "come back in a while" to name.

A door that answers **strictly after** the cursor it was given is what makes this a wait and not a
polling interval: a caller that has just been handed a cursor is held next time instead of being
answered about the same line for ever. The listener's place only ever moves forward, and it is the
only place it moves — whatever the wake names reads what it reads, by its own place.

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
that file and nothing of yours:

```sh
mkdir -p /tmp/pitest/extensions
ln -s "$PWD" /tmp/pitest/extensions/pi-scheduled-work
$EDITOR /tmp/pitest/scheduled-work.json
PI_CODING_AGENT_DIR=/tmp/pitest pi
```

## License

MIT.
