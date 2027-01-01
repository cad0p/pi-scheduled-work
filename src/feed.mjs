// @ts-check
/**
 * feed.mjs — the piercloud's own feed, asked over the door its agents have: one question, and the three answers.
 *
 * SHARED, LIKE github.mjs: the CLI asks a feed over an address (src/source.ts), a server on a piercloud asks it over a
 * unix socket — where the kernel names the caller and no token is needed, so there is no address and no secret here.
 * One file, so that what a question is and what an answer means is written once.
 *
 * A QUESTION IS THE EVENTS EXTENSION'S OWN (src/events.ts): an event type, a cursor, how long to hold, and — this door's
 * addition — which chat these lines stand in ("delivered", "chat") so that the person sees his line read. THE CURSOR IS
 * OPAQUE: it is handed back exactly as it came, and null is "now".
 *
 * THREE ANSWERS, AND THEY ARE NOT THE SAME THING (src/source.ts says the same over an address):
 *   answered - it said something, even if that something is "nothing yet". The cursor moves to what it named.
 *   refused  - a 4xx. This door does not hold this question at all, which is what a feed that has not been given the
 *              feature says. Nobody retries it: a line asked forever against a door that won't answer is a chat that
 *              never stops looking.
 *   dead     - no answer: a missing socket, a drop, a timeout, a 5xx, a body that is not JSON. Normal on a slice whose
 *              feed is restarting: the caller waits and asks again, and the cursor never moves, so nothing is lost.
 *
 * WHAT THIS FILE KNOWS ABOUT A PERSON: nothing. Whether an event carries the person's own words is words.mjs' question
 * (wordsIn), and it answers only when the configuration and the event both say so.
 */
import { request } from "node:http";

/** @typedef {import("./events.js").EventOccurrence} Occurrence */

/**
 * @typedef {object} Answered
 * @property {"answered"} kind
 * @property {Occurrence[]} events
 * @property {string | null} cursor Where the next question starts: null only when neither the door nor the caller named
 *   one, which is "now" for the next question as well.
 * @property {boolean} truncated Delivery started later than the cursor that was sent: something was skipped.
 * @property {boolean} hasMore More stands ready now: ask again at once.
 * @property {number} nextPollMs How long this door asks to be left alone.
 * @property {number} elapsedMs How long the answer took, so a caller can wait out a hold the door did not take.
 */
/**
 * @typedef {object} Refused
 * @property {"refused"} kind
 * @property {string} why
 */
/**
 * @typedef {object} Dead
 * @property {"dead"} kind
 * @property {string} why
 */
/** @typedef {Answered | Refused | Dead} Answer */

/** The event type a line of the person's is, in this door's own catalogue (pc-feed's serve.py: EVENT_NAME). */
export const EVENT_NAME = "home-updates.line";

/** Statuses that say nothing about whether this door holds the question: a bad moment, not a refusal. */
const TRANSIENT = new Set([401, 403, 408, 425, 429]);
/** A body past this is not an answer this package will hold in memory. The door bounds its own at 50 events. */
const MOST_BYTES = 8 * 1024 * 1024;

/** @param {unknown} value @param {number} fallback */
const count = (value, fallback) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback);

/**
 * One event, as this package reads it: the extension's fields and nothing else (as src/source.ts).
 * @param {unknown} raw @returns {Occurrence | undefined}
 */
function oneEvent(raw) {
	if (typeof raw !== "object" || raw === null) return undefined;
	const event = /** @type {Record<string, unknown>} */ (raw);
	if (typeof event.eventId !== "string" || event.eventId === "") return undefined;
	return {
		...(typeof event.cursor === "string" ? { cursor: event.cursor } : {}),
		eventId: event.eventId,
		name: typeof event.name === "string" ? event.name : "",
		timestamp: typeof event.timestamp === "string" ? event.timestamp : "",
		data: typeof event.data === "object" && event.data !== null && !Array.isArray(event.data) ? /** @type {{[key: string]: unknown}} */ (event.data) : {},
	};
}

/**
 * One question to a door on a socket. Never throws: every failure is one of the three answers.
 *
 * @param {object} where
 * @param {string} where.door The socket's path. The caller names it; this package holds no address of anyone's.
 * @param {string} where.event The event type asked for (a plain feed's line is EVENT_NAME).
 * @param {number} [where.hold] Seconds the door is asked to hold the question for when there is nothing to deliver.
 * @param {number} [where.maxEvents] Cap on the events one answer may carry.
 * @param {number} [where.timeoutSeconds] The longest a question may take, hold included.
 * @param {boolean} [where.words] Ask for the person's own words with each event (default true).
 * @param {Record<string, string>} [where.headers] Extra headers, for a door that wants them (a machine's token).
 * @param {string | null} [cursor] Where to start. null: now, and maxAgeMs may reach back.
 * @param {AbortSignal} [signal]
 * @param {{hold?: number, maxAgeMs?: number, maxEvents?: number, delivered?: string[], chat?: string}} [asks]
 *   What this chat has of the answer: the events that stand in it now, and which chat that is.
 * @returns {Promise<Answer>}
 */
export function ask(where, cursor = null, signal, asks = {}) {
	const hold = asks.hold ?? where.hold ?? 20;
	const body = {
		name: where.event,
		...(where.words === false ? {} : { arguments: { words: true } }),
		cursor,
		maxEvents: asks.maxEvents ?? where.maxEvents ?? 50,
		hold,
		...(asks.maxAgeMs === undefined ? {} : { maxAgeMs: asks.maxAgeMs }),
		...(asks.delivered === undefined || asks.delivered.length === 0 ? {} : { delivered: asks.delivered }),
		...(asks.chat === undefined ? {} : { chat: asks.chat }),
	};
	const said = JSON.stringify(body);
	const startedAt = Date.now();
	// A question is never open longer than its hold plus a few seconds: a door that held and then died must not keep the
	// caller's next question behind it. The ceiling is the one src/config.ts clamps to, and for the same reason:
	// AbortSignal.timeout throws outside those bounds.
	const timeoutSeconds = Math.max(1, Math.min(where.timeoutSeconds ?? hold + 10, 3600));

	return new Promise((resolve) => {
		/** @type {import("node:http").ClientRequest} */
		let asked;
		let settled = false;
		/** @param {Answer} answer */
		const end = (answer) => {
			if (settled) return;
			settled = true;
			asked?.destroy();
			resolve(answer);
		};
		asked = request(
			{
				socketPath: where.door,
				path: "/events",
				method: "POST",
				headers: { "content-type": "application/json", "content-length": Buffer.byteLength(said), ...(where.headers ?? {}) },
				timeout: timeoutSeconds * 1000,
			},
			(answer) => {
				/** @type {Buffer[]} */
				const parts = [];
				let size = 0;
				answer.on("data", (part) => {
					size += part.length;
					if (size > MOST_BYTES) end({ kind: "dead", why: "the answer is longer than any answer this door gives" });
					else parts.push(part);
				});
				answer.on("error", () => end({ kind: "dead", why: "the answer was cut off" }));
				answer.on("end", () => {
					/** @type {any} */
					let parsed;
					try {
						parsed = JSON.parse(Buffer.concat(parts).toString("utf8"));
					} catch {
						end({ kind: "dead", why: "the answer is not JSON" });
						return;
					}
					const status = answer.statusCode ?? 0;
					if (status >= 400 && status < 500) {
						const why = typeof parsed?.error === "string" ? parsed.error : `the door answered ${status}`;
						// A 408, a 425 and a 429 are a bad moment and not a refusal, exactly as over an address.
						end(TRANSIENT.has(status) ? { kind: "dead", why } : { kind: "refused", why });
						return;
					}
					if (status !== 200) {
						end({ kind: "dead", why: `the door answered ${status}` });
						return;
					}
					if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
						end({ kind: "dead", why: "the answer is not a JSON object" });
						return;
					}
					/** @type {Occurrence[]} */
					const events = Array.isArray(parsed.events) ? parsed.events.map(oneEvent).filter((/** @type {Occurrence | undefined} */ one) => one !== undefined) : [];
					end({
						kind: "answered",
						events: /** @type {Occurrence[]} */ (events),
						// An answer that names no cursor leaves the caller where it was: the cursor in the result REPLACES
						// the one that was sent, and an absent one is not a place this package may invent.
						cursor: typeof parsed.cursor === "string" ? parsed.cursor : cursor,
						truncated: parsed.truncated === true,
						hasMore: parsed.hasMore === true,
						nextPollMs: count(parsed.nextPollMs, 0),
						elapsedMs: Date.now() - startedAt,
					});
				});
			},
		);
		asked.on("timeout", () => end({ kind: "dead", why: `no answer in ${timeoutSeconds}s (the line is dead)` }));
		asked.on("error", (error) => {
			const code = /** @type {NodeJS.ErrnoException} */ (error).code;
			end({ kind: "dead", why: code === "ENOENT" || code === "ECONNREFUSED" ? "the feed's door for agents is not there" : error instanceof Error ? error.message : String(error) });
		});
		if (signal) {
			if (signal.aborted) end({ kind: "dead", why: "the session closed" });
			else signal.addEventListener("abort", () => end({ kind: "dead", why: "the session closed" }), { once: true });
		}
		asked.end(said);
	});
}


/**
 * The names this door knows the person by (a `health` read). Empty when it does not answer: a caller then says what it
 * can without a name, and asks again later.
 *
 * @param {string} door
 * @param {AbortSignal} [signal]
 * @returns {Promise<string[]>}
 */
export function names(door, signal) {
	return new Promise((resolve) => {
		let settled = false;
		/** @param {string[]} answer */
		const end = (answer) => {
			if (settled) return;
			settled = true;
			asked?.destroy();
			resolve(answer);
		};
		const asked = request({ socketPath: door, path: "/health", method: "GET", timeout: 10_000 }, (answer) => {
			/** @type {Buffer[]} */
			const parts = [];
			let size = 0;
			answer.on("data", (part) => {
				size += part.length;
				if (size > MOST_BYTES) end([]);
				else parts.push(part);
			});
			answer.on("error", () => end([]));
			answer.on("end", () => {
				try {
					const said = JSON.parse(Buffer.concat(parts).toString("utf8"));
					const his = said?.hisNames;
					end(Array.isArray(his) ? his.filter((one) => typeof one === "string" && one.trim() !== "") : []);
				} catch {
					end([]);
				}
			});
		});
		asked.on("timeout", () => end([]));
		asked.on("error", () => end([]));
		if (signal) {
			if (signal.aborted) end([]);
			else signal.addEventListener("abort", () => end([]), { once: true });
		}
		asked.end();
	});
}
