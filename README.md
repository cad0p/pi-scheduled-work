# pi-scheduled-work

Start a pi agent because **something happened** — and, in time, because **it is time**.

This release is the package's first piece, **the listener**: an open session holds one question at
a door that can say "there is news, now", and when the answer is yes it puts one line in the chat.
That line starts an idle agent and reaches a working one after its current tool call, so the thing
that happened is acted on in seconds instead of at the agent's next look.

Nothing is scheduled yet. The repo is the home of the rest of it — a clock, a wake for a session
that is closed (systemd user timers), and a screen — and this first piece is written to leave them
room rather than to stand in for them (see [What is not here yet](#what-is-not-here-yet)).

## What it does, in one paragraph

A `watch` entry in the configuration names a place, an address and the line to say. On every
session start — in a **main** session only, never in a subagent — the extension asks that address
one question and asks it again for as long as the session is open: *"is there anything of his that
nobody was shown yet? if not, hold my question for about twenty seconds, then say no."* The place
it asks about is fixed for the whole session, so nothing can be lost between two questions; a drop
makes a line late and never lost, and the pause after a failure grows 1, 2, 3, 5, 8, 13, 15 seconds.
When the answer is yes, one line goes into the chat and that is all: the line carries no words of
anyone's, no ids and no authority — whatever is new is read by the tool that already knows how.
The place then moves to where the answer said the news was, so the next question is held again
instead of being answered about the same line for ever. If nothing newer follows within
`repeatAfterMinutes`, the same line is said once more — the one sense in which an open session can
know that what it said was not acted on — and never a third time.

## Configuration

`<agent dir>/scheduled-work.json` — the same directory pi-background-work keeps its own
`background-work.json` in (`PI_CODING_AGENT_DIR` when set, else `~/.pi/agent`). No file, no
listener: installing the package changes nothing at all until something is named.

```json
{
  "watch": [
    {
      "name": "Somewhere",
      "say": "Someone wrote in {name}, run the tool that reads it",
      "hold": 20,
      "repeatAfterMinutes": 5,
      "lookbackSeconds": 60,
      "timeoutSeconds": 25,
      "http": {
        "url": "https://the.door/agents/wait",
        "headers": { "x-some-token": "file:~/.config/some-tool/token" },
        "body": {}
      }
    }
  ]
}
```

| field | default | what it is |
|---|---|---|
| `name` | — | what the chat and the transcript call it; `{name}` in `say` is replaced with it |
| `say` | `Something happened in {name}.` | the line put in the chat. It should say what to do, not what happened |
| `hold` | `20` | seconds each question is asked to be held |
| `timeoutSeconds` | `hold + 5` | after this, no answer means the line is dead |
| `repeatAfterMinutes` | `5` | how long an unchanged, still-unread state waits before it is said **once** more |
| `lookbackSeconds` | `60` | how far back the first question asks, so a line written just before pi opened is not missed |
| `http.url` | — | the address that holds the question |
| `http.headers` | `{}` | sent with every question. `file:<path>` reads a secret from a file, `env:<NAME>` from the environment |
| `http.body` | `{}` | merged into the question's JSON body besides `since` and `hold` |
| `http.changedField` | `changed` | the answer's field that says there is news |
| `http.busyField` | `busy` | the answer's field that says the door is at its own capacity: not news, not an error |
| `http.readyField` | `ready` | the answer's field that says the door cannot answer about this yet |
| `http.placeField` | `place` | the answer's field that carries where the news is |
| `http.countField` | `count` | the answer's field that carries how much there is |

**A token never has to be in this file**: `file:` keeps the credential where the tool that owns it
already keeps it, and `env:` keeps it out of every file.

## The protocol a source speaks

The package defines this and nothing about any particular place:

```
POST <url>            {"since": "<ISO instant>", "hold": <seconds>, ..."body"}
  -> 200 {"changed": true, "count": 2, "place": "<ISO instant>", ...}
        changed : there is something after "since" - STRICTLY after, milliseconds and all
        count   : how much
        place   : the newest thing's own stamp, which becomes the "since" of the next question
        busy    : true when the door is at its own capacity - ask again shortly
        ready   : false when the door cannot answer about this yet (a switch not turned on)
  -> 4xx  this address does not hold questions at all: the listener says so ONCE and stops
  -> no answer in timeoutSeconds: a dead line; ask again after a growing pause
```

A door that answers at once when `changed` is true, and holds the question otherwise, is what makes
this a wait and not a polling interval — **which is why the comparison is strictly after**: a caller
that has just been told "there is something after P" says P next time, and a door that compared "at
or after" would answer the same yes at once, for ever. A door that cannot compare that way should
say so (a 4xx), and the listener stays quiet rather than polling it.

The listener's own place is the only one it moves. Whatever the wake names reads what it reads, by
its own place, so a lost, late or repeated wake can never lose a line.

## What is not here yet

- **A clock.** `Agent(schedule: …)` lives in pi-subagents today; it moves here, and the list, the
  times and the missed-run rule (one run, told how many were missed) move with it.
- **A wake for a closed session.** A systemd user timer, and then each piece of work deliveries its
  own overdue items when the session opens — the queue this release's listener is one producer for.
- **A screen.** The list, with pause, run-now and delete. In Pi Roam that list belongs to the
  server, with one timer for all of it, not to each chat.

## Development

```sh
npm install
npm run typecheck
```

To try it without installing anything: start a session with its own agent directory and put the
configuration in it — `PI_CODING_AGENT_DIR=/some/empty/dir pi`, with
`/some/empty/dir/scheduled-work.json` naming your source.

## License

MIT.
