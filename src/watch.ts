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
	const line = config.say.replaceAll("{name}", config.name);
	const seen = new Set<string>();
	const remembered: string[] = [];
	let toldAt = 0;         // when the chat was last told about anything
	let nudged = false;     // whether the line we said has already had its one repeat
	let failures = 0;
	let truncated = false;

	while (!signal.aborted) {
		const answer = await poll(config, cursor, signal);
		if (signal.aborted) return;

		if (answer.kind === "refused") {
			// THIS SERVER ANSWERS NO events/poll: an older feed, or an address that is not a door. It
			// stays quiet - no retry, no wake - and says so once, so a person knows why nothing
			// happens instead of finding out days later.
			hooks.notice(`${config.name}: ${answer.why}. Nothing is being listened to.`);
			return;
		}
		if (answer.kind === "dead") {
			// A DEAD LINE IS THE NORMAL CASE on a phone hotspot. The cursor is NOT moved: a drop
			// makes a line late and never lost.
			const wait = RETRY_SECONDS[Math.min(failures, RETRY_SECONDS.length - 1)] ?? 15;
			failures += 1;
			await pause(wait, signal);
			continue;
		}
		failures = 0;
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
			try {
				hooks.wake(line, { events: fresh, event: config.trigger.event, truncated: answer.truncated });
			} catch {
				// THE WAKE DID NOT REACH THE SESSION: leave the cursor where it is, so the same events
				// are asked about again - the one case where "say it again" is the whole fix.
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
			// again for it. This is the one sense in which an open session can know that what it
			// said was not acted on.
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
		// capacity, and "much later" when it cannot answer yet at all). Otherwise the hold it was
		// asked for is the pace: a server that answered at once without anything has not held the
		// question, and asking again immediately would be this caller's flood, not the server's.
		const next = answer.nextPollMs ?? 0;
		if (next > 0) {
			await pause(next / 1000, signal);
			continue;
		}
		// AN ANSWER THAT BROUGHT EVENTS IS NOT A HELD QUESTION: it came back at once, the cursor has
		// moved, and the NEXT question is the one the door will hold. Waiting here as though the hold
		// had been spent is what makes a line written a second after another late by a whole hold -
		// measured 13 s and 18 s on 2026-12-25 before this line existed.
		if (answer.events.length > 0) continue;
		const rest = config.hold * 1000 - answer.elapsedMs;
		if (rest > 0) await pause(rest / 1000, signal);
		if (cursor === null) await pause(DEAD_CURSOR_SECONDS, signal);
	}
}
