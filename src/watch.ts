/**
 * watch.ts — one event subscription, asked over and over, and what the chat gets of it.
 *
 * AN EVENT IS OVER ONCE IT STANDS IN THE CHAT, and not when it was handed to pi: pi queues a message
 * for a working agent and throws the queue away when the person presses Escape. So each message
 * says which events it holds and from where to ask again, and the chat's own file is the only
 * memory: after a reload, a restart or a rewind it says what has come and where to go on. A message
 * that isn't in the chat although the agent is idle is sent again. In doubt an event comes twice.
 *
 * THE CURSOR IS THE SERVER'S. It is handed back exactly as it was given, and the server's own
 * comparison (strictly after) is what makes the next question a wait instead of an answer at once.
 *
 * A DEAD LINE IS THE NORMAL CASE on a laptop on a phone hotspot, so it is a pause and not an error:
 * 1, 2, 3, 5, 8, 13, 15 seconds and then 15. The cursor is never moved by a failure, so a drop makes
 * a line late and never lost.
 */

import type { WatchConfig } from "./config.js";
import type { EventCursor, EventOccurrence } from "./events.js";
import { poll } from "./source.js";
import { named } from "./words.mjs";

/** What a message in the chat keeps of the events it brought: enough to go on from there. */
export interface Brought {
	/** The trigger's name: several can listen in one chat. */
	source: string;
	events: string[];
	/** Where to ask again so that nothing is missed. null: from `since`. */
	from: EventCursor;
}

export interface WatchHooks {
	/** Whether this pi is the one that listens now. Another chat can take over, or the same chat in another window. */
	mine: () => boolean;
	/** All that was handed over stands in the chat: another chat that takes over goes on from here. */
	reached: (from: EventCursor) => void;
	/** Hand events to the chat. */
	bring: (events: EventOccurrence[], brought: Brought) => void;
	/** Whether the agent is at work: then a message that isn't in the chat yet is still in pi's queue. */
	busy: () => boolean;
	/** Something a person should know once. */
	notice: (what: string) => void;
	/** The server answers, or it hasn't for a while. */
	answers: (yes: boolean) => void;
}

/** Where a chat is in one subscription. */
export interface Place {
	/** The chat's session id. */
	chat: string;
	from: EventCursor;
	/** When listening began, here or in the chat before: a null cursor reaches back to it. */
	since: number;
	/** What stands in the chat already. */
	had: string[];
}

const RETRY_SECONDS = [1, 2, 3, 5, 8, 13, 15];
/** After so many dead questions in a row a person is told. */
const TOLD_AFTER = 3;
/** How often a pi that isn't the one to listen looks whether it is now, and how often a lost message is looked for. */
const LOOK_SECONDS = 2;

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

/** Seconds after so many tries. */
const waitAfter = (tries: number) => RETRY_SECONDS[Math.min(tries, RETRY_SECONDS.length) - 1] ?? 15;

interface Sent {
	events: EventOccurrence[];
	brought: Brought;
	/** Where to go on once it stands in the chat. */
	next: EventCursor;
	at: number;
	tries: number;
}

export function watch(config: WatchConfig, hooks: WatchHooks, place: Place, signal: AbortSignal) {
	const had = new Set(place.had);
	/** Handed to pi and not in the chat yet. */
	const open: Sent[] = [];
	let handed = place.from;

	const hand = (sent: Sent) => {
		sent.at = Date.now();
		sent.tries += 1;
		hooks.bring(sent.events, sent.brought);
	};

	const again = setInterval(() => {
		if (open.length === 0 || hooks.busy() || !hooks.mine()) return;
		for (const sent of open) if (Date.now() - sent.at > Math.max(LOOK_SECONDS, waitAfter(sent.tries)) * 1000) hand(sent);
	}, LOOK_SECONDS * 1000);
	again.unref?.();
	signal.addEventListener("abort", () => clearInterval(again), { once: true });

	/** The writer sees that it was read. Told again with the next message when it fails. */
	let untold = place.had;
	const tell = async () => {
		const delivered = untold;
		if (delivered.length === 0) return;
		const answer = await poll(config, null, signal, { hold: 0, maxAgeMs: 0, delivered, chat: place.chat });
		if (answer.kind === "answered") untold = untold.filter((id) => !delivered.includes(id));
	};

	const loop = async () => {
		let cursor = place.from;
		let failures = 0;
		let refused = false; // a credential refusal is said once, not once per try
		let truncated = false;
		void tell().catch(() => undefined);

		while (!signal.aborted) {
			if (!hooks.mine()) {
				await pause(LOOK_SECONDS, signal);
				continue;
			}
			const sent = cursor;
			// A null cursor is "now", and `maxAgeMs` asks the door to reach back to when this chat began to listen.
			const answer = await poll(config, cursor, signal, cursor === null ? { maxAgeMs: Date.now() - place.since } : {});
			if (signal.aborted) return;

			if (answer.kind === "refused") {
				// This address answers no events/poll: no retry, and said once, so that a person knows why nothing comes.
				hooks.answers(false);
				hooks.notice(`${named(config.name, config.from)}: ${answer.why}. Nothing is being listened to.`);
				return;
			}
			if (answer.kind === "dead") {
				if (answer.credential && !refused) {
					hooks.notice(`${named(config.name, config.from)}: ${answer.why}. Asking again every fifteen seconds.`);
					refused = true;
				}
				failures += 1;
				if (failures === TOLD_AFTER) hooks.answers(false);
				await pause(waitAfter(failures), signal);
				continue;
			}
			failures = 0;
			refused = false;
			hooks.answers(true);
			if (answer.truncated && !truncated) {
				hooks.notice(`${named(config.name, config.from)}: the server says some events were skipped (truncated), so something may not have been said.`);
				truncated = true;
			}
			// Another chat can have taken over while the question was held: what came is that chat's.
			if (!hooks.mine()) continue;

			const fresh = answer.events.filter((event) => !had.has(event.eventId));
			for (const event of fresh) had.add(event.eventId);
			if (fresh.length > 0) {
				// Asked again from before the oldest message that isn't in the chat yet, or this one would hide it.
				const one: Sent = { events: fresh, brought: { source: config.name, events: fresh.map((event) => event.eventId), from: open[0]?.brought.from ?? sent }, next: answer.cursor ?? sent, at: 0, tries: 0 };
				open.push(one);
				handed = one.next;
				hand(one);
			}

			// What an answer without a cursor leaves is the place that was asked from.
			if (answer.cursor !== null) cursor = answer.cursor;
			// A door that neither held the question nor moved the place would be asked at full speed for ever.
			const moved = answer.cursor !== null && answer.cursor !== sent;
			if (answer.hasMore && moved) continue;
			const next = answer.nextPollMs ?? 0;
			if (next > 0) {
				await pause(next / 1000, signal);
				continue;
			}
			if (!moved || answer.events.length === 0) {
				const rest = Math.max(1, config.hold) - answer.elapsedMs / 1000;
				if (answer.elapsedMs < config.hold * 900 && rest > 0) await pause(rest, signal);
			}
		}
	};

	return {
		done: loop(),
		/** These stand in the chat now. */
		stands(events: readonly string[]) {
			const at = open.findIndex((sent) => sent.brought.events.every((id) => events.includes(id)));
			if (at >= 0) {
				open.splice(at, 1);
				if (open.length === 0) hooks.reached(handed);
			}
			untold = [...untold, ...events];
			void tell().catch(() => undefined);
		},
	};
}
