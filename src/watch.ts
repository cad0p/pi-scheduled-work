/**
 * watch.ts — one event subscription, asked over and over, and the one line it becomes in the chat.
 *
 * THE RULE THIS LOOP KEEPS: ONE WAKE PER EVENT, a single repeat if nothing newer follows within a
 * sensible time, and never a flood. Three things make that true and each is one line of the design:
 *
 *   - THE CURSOR IS THE SERVER'S, NOT OURS. It is handed back exactly as it was given, and the
 *     server's own comparison (strictly after) is what makes a question that has already been
 *     answered be HELD the next time instead of answered at once for ever. Nothing here moves
 *     anybody else's reading place: the tool the wake names reads what it reads, by its own place.
 *   - THE SAME EVENT TWICE IS DROPPED, by eventId, which is what that field is for. A reconnect, a
 *     replayed page or a server that answers the same question twice cannot say the same line twice.
 *   - A FAILED WAKE IS SAID AGAIN. If telling the chat throws, or the server says nothing newer has
 *     followed for a whole window, the cursor is NOT moved and the line is said once more. That is
 *     the "if the wake is lost, say it again" rule, with a real signal behind it.
 *
 * A DEAD LINE IS THE NORMAL CASE on a laptop on a phone hotspot, so it is a pause and not an error:
 * 1, 2, 3, 5, 8, 13, 15 seconds and then 15. The cursor is never moved by a failure, so a drop makes
 * a line late and never lost.
 */

import type { WatchConfig } from "./config.js";
import type { EventCursor } from "./events.js";
import { poll } from "./source.js";

export interface WatchHooks {
	/** Put one line in the chat. It carries no words of anyone's: the words are the server's. */
	wake: (line: string, details: Record<string, unknown>) => void;
	/** Something a person should know once, and the loop never says twice. */
	notice: (what: string) => void;
}

const RETRY_SECONDS = [1, 2, 3, 5, 8, 13, 15];
const WAKE_RETRY_SECONDS = 15;
const DEAD_CURSOR_SECONDS = 15;
/** How many event ids are remembered. A day of a busy feed is far inside it. */
const SEEN_LIMIT = 2000;

/** Sleep, and end early when the session does. `unref` keeps a pending pause from holding pi open. */
export function pause(seconds: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal.aborted) {
			resolve();
			return;
		}
		const done = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", done);
			resolve();
		};
		const timer = setTimeout(done, Math.max(0, seconds * 1000));
		timer.unref?.();
		signal.addEventListener("abort", done, { once: true });
	});
}

export async function watch(config: WatchConfig, hooks: WatchHooks, signal: AbortSignal): Promise<void> {
	// NULL IS "NOW" in the event shape, and `maxAgeMs` asks the door to reach back that far from now,
	// so a line written while pi was closed is still heard when it opens.
	let cursor: EventCursor = null;
	const windowMs = Math.max(1, config.repeatAfterMinutes * 60) * 1000;
	const pacedMs = Math.max(1, config.hold) * 1000;
	const line = config.say.replaceAll("{name}", config.name);
	const seen = new Set<string>();
	const remembered: string[] = [];
	let toldAt = 0;         // when the chat was last told about anything
	let nudged = false;     // whether the line we said has already had its one repeat
	let failures = 0;
	let truncated = false;
	let refused = false;    // a credential refusal is said once, not once per try

	while (!signal.aborted) {
		const sent = cursor;
		const answer = await poll(config, cursor, signal);
		if (signal.aborted) return;

		if (answer.kind === "refused") {
			// THIS SERVER ANSWERS NO events/poll: an older feed, or an address that is not a door. It
			// stays quiet - no retry, no wake - and says so once, so a person knows why nothing
			// happens instead of finding out days later. Only an answer that says the DOOR does not
			// exist stops a watch: a refusal of the CREDENTIAL is "dead" (src/source.ts), because a
			// rotated or unreadable secret is a thing that comes back by itself.
			hooks.notice(`${config.name}: ${answer.why}. Nothing is being listened to.`);
			return;
		}
		if (answer.kind === "dead") {
			// A DEAD LINE IS THE NORMAL CASE on a phone hotspot: a drop, a timeout, a 5xx, a secret
			// that could not be read, or a credential the server refused. The cursor is NOT moved: a
			// drop makes a line late and never lost. Said once, so a person can see WHY nothing
			// arrives, without a line every fifteen seconds.
			if (answer.credential && !refused) {
				hooks.notice(`${config.name}: ${answer.why}. Asking again every fifteen seconds.`);
				refused = true;
			}
			const wait = RETRY_SECONDS[Math.min(failures, RETRY_SECONDS.length - 1)] ?? 15;
			failures += 1;
			await pause(wait, signal);
			continue;
		}
		failures = 0;
		refused = false;
		if (answer.truncated && !truncated) {
			hooks.notice(`${config.name}: the server says some events were skipped (truncated), so something may not have been said.`);
			truncated = true;
		}

		const fresh: string[] = [];
		for (const event of answer.events) {
			if (seen.has(event.eventId)) continue;
			seen.add(event.eventId);
			remembered.push(event.eventId);
			fresh.push(event.eventId);
		}
		while (remembered.length > SEEN_LIMIT) {
			const gone = remembered.shift();
			if (gone !== undefined) seen.delete(gone);
		}

		const now = Date.now();
		if (fresh.length > 0) {
			// ONE LINE FOR THE WHOLE BATCH, and the ids go with it. THIS CALL CANNOT TELL WHETHER THE
			// CHAT TOOK IT: pi's sendMessage returns void and reports a delivery failure to its own
			// error channel rather than throwing (agent-session.js, tried by a reader 2026-12-25), so
			// a lost delivery is invisible here. What covers that is THE ONE REPEAT below: nothing
			// newer follows for a whole window, so the same line is said once more, and that repeat
			// is the retry. A host that DOES throw is still handled, and the cursor then stays put.
			try {
				hooks.wake(line, { events: fresh, event: config.trigger.event, truncated: answer.truncated });
			} catch {
				for (const id of fresh) {
					seen.delete(id);
					const at = remembered.indexOf(id);
					if (at >= 0) remembered.splice(at, 1);
				}
				await pause(WAKE_RETRY_SECONDS, signal);
				continue;
			}
			toldAt = now;
			nudged = false;
		} else if (toldAt > 0 && !nudged && now - toldAt >= windowMs) {
			// NOTHING NEWER HAS FOLLOWED IN A WHOLE WINDOW: say the same line once more, then never
			// again for it. This is the one sense in which an open session can know that what it said
			// was not acted on - and, since a delivery failure is invisible (above), it is also the
			// only retry there is.
			try {
				hooks.wake(line, { repeat: true, event: config.trigger.event });
				nudged = true;
			} catch {
				await pause(WAKE_RETRY_SECONDS, signal);
				continue;
			}
		}

		if (answer.cursor !== null) cursor = answer.cursor;
		if (answer.hasMore) continue;

		// THE SERVER'S OWN PACE, IF IT NAMED ONE (it says "come back shortly" when it is at its own
		// capacity, and "much later" when it cannot answer about this yet).
		const next = answer.nextPollMs ?? 0;
		if (next > 0) {
			await pause(next / 1000, signal);
			continue;
		}
		// AND A PACE OF OUR OWN WHENEVER THE PLACE DID NOT MOVE. This is not the case of a door that
		// held the question; it is the case of one that answered at once - with nothing, or with
		// events whose cursor is null or unchanged (src/source.ts tolerates both). Asking again at
		// once would be a full-rate loop against the door, and no line would arrive any sooner for
		// it. A held answer came back at the end of its hold, so nothing is added there either.
		const advanced = answer.cursor !== null && answer.cursor !== sent;
		const spent = answer.elapsedMs >= pacedMs * 0.9;
		// WHEN A PACE IS NEEDED AT ALL, AND THE SECOND HALF IS THE WHOLE POINT: a door that answered
		// AT ONCE WITH EVENTS and moved its cursor is the normal news path - asking again at once is
		// what makes the NEXT line arrive in a fifth of a second, and the door holds the next question
		// by itself. A pace there would put a whole hold in front of every second line (a reader's
		// finding on the third cut of this line, 2026-12-25: it is the 13 s/18 s delay this commit
		// came from, back on the path that produced the measured 0.23 s).
		const needsPace = !advanced || fresh.length === 0;
		if (needsPace) {
			// A HOLD ALREADY SPENT IS NOT WAITED AGAIN (the same reader's finding: an earlier cut
			// added a whole period on top of a door that had held its question and named no cursor).
			const rest = spent ? 0 : (pacedMs - answer.elapsedMs) / 1000;
			if (rest > 0) await pause(rest, signal);
		}
	}
}
