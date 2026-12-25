# pi-scheduled-work

Start a pi agent because **something happened** — and, in time, because **it is time**.

This release is the package's first piece, **the listener**: an open session holds one question at a
source that can say "there is news, now", and when the answer is yes it puts one line in the chat.
That line starts an idle agent and reaches a working one after its current tool call, so the thing
that happened is acted on in seconds instead of at the agent's next look.

Nothing is scheduled yet. The repo is the home of the rest of it — a clock, a wake for a session
that is closed (systemd user timers), and a screen — and this first piece is written to leave them
room rather than to stand in for them (see [What is not here yet](#what-is-not-here-yet)).

## What it does, in one paragraph

The configuration names **servers** (where a source is, and how to authenticate to it) and
**triggers** (what starts an agent). A trigger of type `event` names a server and an event type. On
every session start — in a **main** session only, never in a subagent — the extension asks that
server an `events/poll` held open for about twenty seconds and asks again for as long as the
session is open. When events arrive it puts **one line** in the chat, and that is all: the line
carries no words of anyone's, no ids and no authority — whatever is new is read by the tool the line
names. A drop makes a line late and never lost (the places asked about only move forward, and a
failure never moves one); the pause after a failure grows 1, 2, 3, 5, 8, 13, 15 seconds. If nothing
newer follows for `repeatAfterMinutes`, the same line is said once more and never a third time.

## Configuration

`<agent dir>/scheduled-work.json` — the same directory pi-background-work keeps its own
`background-work.json` in (`PI_CODING_AGENT_DIR` when set, else `~/.pi/agent`). No file, no
listener: installing the package changes nothing at all until something is named.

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
| `servers` | — | name → `{url, headers, body}`. A header's value may be `file:<path>` or `env:<NAME>`, so a secret never has to be in this file |
| `triggers[].type` | — | `"event"` today. `at`, `every` and `cron` are declared and refused with one line each |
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

## The event shape, and the protocol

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

- **A clock.** `Agent(schedule: …)` lives in pi-subagents today; it moves here, and the list, the
  times and the missed-run rule (one run, told how many were missed) move with it.
- **A wake for a closed session.** A systemd user timer, and each piece of work then delivers its own
  overdue items when the session opens.
- **A screen.** The list, with pause, run-now and delete. In Pi Roam that list belongs to the server,
  with one timer for all of it, not to each chat.
- **A second adapter.** GitHub's CI runs and pull requests are a `servers` entry and an event name,
  plus whatever turns GitHub's records into events; nothing in the listener changes for them.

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
