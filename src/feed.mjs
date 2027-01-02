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

/**
 * One occurrence, in the events extension's own shape (src/events.ts is the copy this package reads; a server that only
 * carries this file does not have it, so the three fields are written out here too).
 * @typedef {{eventId: string, name: string, timestamp: string, data: {[key: string]: unknown}, cursor?: string}} Occurrence
 */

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
 * @property {boolean} [credential] A credential was missing or refused (a 401 or a 403): worth one notice, and worth
 *   retrying, as src/source.ts says it.
 */
/** @typedef {Answered | Refused | Dead} Answer */

/** The event type a line of the person's is, in this door's own catalogue (pc-feed's serve.py: EVENT_NAME). */
export const EVENT_NAME = "home-updates.line";

/** Statuses that say nothing about whether this door holds the question: a bad moment, not a refusal. */
const TRANSIENT = new Set([401, 403, 408, 425, 429]);
/** A body past this is not an answer this package will hold in memory. The door bounds its own at 50 events. */
const MOST_BYTES = 8 * 1024 * 1024;

/** What nobody sees, and what turns a line around (as src/config.ts and src/words.mjs). */
const UNSEEN = /(?![\n\t\u200c\u200d])[\p{Cc}\p{Cf}]/gu;

/**
 * What a door says, as a line a chat may show: one line, short, and nothing that could turn the screen around. A door's
 * own sentence is somebody else's text (a reader's finding on 2026-01-01: 5033 characters, a newline and a bidi mark
 * reached the chat's notice through `why`).
 * @param {unknown} text @param {string} fallback
 */
const trouble = (text, fallback) => {
	const said = typeof text === "string" ? text.replace(UNSEEN, "").replace(/\s+/g, " ").trim() : "";
	return said === "" ? fallback : said.slice(0, 300);
};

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
 * @param {{hold?: number, maxAgeMs?: number, maxEvents?: number, delivered?: string[], chat?: string, project?: string}} [asks]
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
		// THE FOLDER THE ASKING CHAT STANDS IN (lane guest-updates-b): a guest's line is handed only to a chat that names the
		// folder whose Updates it was written in, and an absent one is a question about nobody's folder (the owner's lines come
		// either way, so an older caller loses nothing).
		...(asks.project === undefined || asks.project === "" ? {} : { project: asks.project }),
	};
	const said = JSON.stringify(body);
	const startedAt = Date.now();
	// A DEADLINE, NOT A SOCKET IDLE TIMEOUT (a reader's finding, 2026-01-01): Node's `timeout` only fires on silence, so
	// a door that writes one byte every few seconds kept the caller's question open for ever. This ends the question at
	// hold plus a few seconds, whatever the door is doing, and the ceiling is the hour src/config.ts clamps to.
	const timeoutSeconds = Math.max(1, Math.min(where.timeoutSeconds ?? hold + 10, 3600));

	return new Promise((resolve) => {
		/** @type {import("node:http").ClientRequest} */
		let asked;
		let settled = false;
		/** @type {NodeJS.Timeout | undefined} */
		let deadline;
		/** @type {(() => void) | undefined} */
		let aborted;
		/** @param {Answer} answer */
		const end = (answer) => {
			if (settled) return;
			settled = true;
			clearTimeout(deadline);
			if (aborted !== undefined) signal?.removeEventListener("abort", aborted);
			asked?.destroy();
			resolve(answer);
		};
		deadline = setTimeout(() => end({ kind: "dead", why: `no answer in ${timeoutSeconds}s (the line is dead)` }), timeoutSeconds * 1000);
		deadline.unref?.();
		asked = request(
			{
				socketPath: where.door,
				path: "/events",
				method: "POST",
				headers: { "content-type": "application/json", "content-length": Buffer.byteLength(said), ...(where.headers ?? {}) },
			},
			(answer) => {
				// THE STATUS IS THE ANSWER, and a 4xx is believed before its body is read (a reader's finding, 2026-01-01:
				// an empty or foreign 404 body became "dead", so the one case a refusal exists for never fired). A door's own
				// sentence is used when it is there, and one short line either way.
				const status = answer.statusCode ?? 0;
				if (status >= 400 && status < 600) {
					/** @type {Buffer[]} */
					const said = [];
					let size = 0;
					const decide = () => {
						/** @type {any} */
						let parsed;
						try {
							parsed = JSON.parse(Buffer.concat(said).toString("utf8"));
						} catch {
							parsed = undefined;
						}
						const why = trouble(parsed?.error, `the door answered ${status}`);
						// A 408, a 425, a 429 and a refused credential say nothing about whether this door holds the question.
						if (TRANSIENT.has(status)) end({ kind: "dead", why, credential: status === 401 || status === 403 });
						else if (status >= 500) end({ kind: "dead", why });
						else end({ kind: "refused", why });
					};
					answer.on("data", (part) => {
						size += part.length;
						if (size > 64 * 1024) answer.destroy();
						else said.push(part);
					});
					answer.on("error", decide);
					answer.on("end", decide);
					return;
				}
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
					if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
						end({ kind: "dead", why: "the answer is not a JSON object" });
						return;
					}
					/** @type {Occurrence[]} */
					const events = Array.isArray(parsed.events) ? parsed.events.map(oneEvent).filter((/** @type {Occurrence | undefined} */ one) => one !== undefined) : [];
					end({
						kind: "answered",
						events,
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
		asked.on("error", (error) => {
			const code = /** @type {NodeJS.ErrnoException} */ (error).code;
			end({ kind: "dead", why: code === "ENOENT" || code === "ECONNREFUSED" ? "the feed's door for agents is not there" : trouble(error instanceof Error ? error.message : String(error), "the question could not be sent") });
		});
		if (signal) {
			aborted = () => end({ kind: "dead", why: "the session closed" });
			if (signal.aborted) aborted();
			else signal.addEventListener("abort", aborted, { once: true });
		}
		asked.end(said);
	});
}

/**
 * @typedef {object} Opened
 * @property {"open"} kind
 * @property {() => void} stop Ends this stream. The cursor the last callback named is where a new one starts.
 */
/** @typedef {Opened | Refused | Dead} Opening */

/** How long a stream may go silent before the connection is called not there: the door's granted heartbeat, times this. */
const SILENCE = 3;

/**
 * ONE OPEN CONNECTION, AND EVERY LINE PUSHED THE MOMENT ITS WRITE COMMITS (the events extension's events/stream).
 *
 * WHY IT EXISTS: ask() above is a held QUESTION. The door can only look at its own store on a clock, so a line waits up to
 * one look for its row and a row waits for the rows asked before it. This is the extension's own PUSH half, and nothing
 * here waits on a clock: the write wakes the door (a condition inside its own process), so a line is on the wire in the
 * time a socket takes to carry it.
 *
 * THE SHAPE IS THE EXTENSION'S (src/events.ts is that file's copy for the poll; these are the push frames of the same
 * file, field for field):
 *   notifications/events/active     cursor, truncated, heartbeatMs - first, and it is what "open" means here;
 *   notifications/events/event      eventId, name, timestamp, data, cursor - one per line, in order;
 *   notifications/events/heartbeat  cursor - nothing was written, and where the door has looked up to;
 *   notifications/events/error      error - recoverable: the stream stays open and this package says nothing of its own;
 *   notifications/events/terminated error - the door ended this subscription, and a new one starts at the cursor.
 *
 * THE THREE ANSWERS ARE ask()'s THREE, AND THEY MEAN THE SAME THING, because a caller must be able to fall back on them:
 *   open     - the door holds this verb, and it is holding the connection. Everything after this arrives through hands.
 *   refused  - a 4xx before the first frame: this door does not hold an events/stream at all, which is what a feed that
 *              has not been given it says. The caller asks with ask() instead, exactly as it did before this existed.
 *   dead     - no stream: a missing socket, a drop, a timeout, a 5xx, or too many streams. Worth asking again later.
 *
 * WHAT THIS PACKAGE NEVER DOES: parse the cursor. It is a subscription position and it is the door's, so it is handed to
 * the caller as it came and given back unchanged.
 *
 * @param {object} where
 * @param {string} where.door The socket's path.
 * @param {string} where.event The event type asked for (a plain feed's line is EVENT_NAME).
 * @param {number} [where.heartbeatMs] What this caller would like between heartbeats; the door's grant is what counts.
 * @param {number} [where.timeoutSeconds] The longest the door may take to OPEN the stream.
 * @param {boolean} [where.words] Ask for the person's own words with each event (default true).
 * @param {Record<string, string>} [where.headers] Extra headers, for a door that wants them (a machine's token).
 * @param {string | null} [cursor] Where to start. null (and "") is "now": nothing is replayed.
 * @param {AbortSignal} [signal]
 * @param {{maxAgeMs?: number}} [asks] Do not replay anything older than this, and the door says when it could not.
 * @param {object} [hands]
 * @param {(active: {cursor: string | null, truncated: boolean, heartbeatMs: number}) => void} [hands.onActive]
 * @param {(event: Occurrence, opened: {truncated: boolean}) => void} [hands.onEvent] One line, in the order written.
 * @param {(cursor: string | null) => void} [hands.onHeartbeat] The place the door has looked up to: a cursor to resume from.
 * @param {(ended: Refused | Dead) => void} [hands.onEnd] The stream stopped after it was open. kind "dead" is worth a
 *   new stream from the last cursor; a Refused cannot happen here and is passed on all the same.
 * @returns {Promise<Opening>}
 */
export function stream(where, cursor = null, signal, asks = {}, hands = {}) {
	const body = {
		name: where.event,
		...(where.words === false ? {} : { arguments: { words: true } }),
		cursor: cursor === "" ? null : cursor,
		// THIS CALLER'S NAME FOR THIS ONE STREAM, which is the extension's own subscriptionId: the frames carry it back, so
		// a log that shows two streams shows which is which. Never a secret and never a place: any short name will do.
		id: "pi-scheduled-work-" + Math.random().toString(36).slice(2, 10),
		...(asks.maxAgeMs === undefined ? {} : { maxAgeMs: asks.maxAgeMs }),
		...(where.heartbeatMs === undefined ? {} : { heartbeatMs: where.heartbeatMs }),
	};
	const said = JSON.stringify(body);
	const opening = Math.max(1, Math.min(where.timeoutSeconds ?? 30, 3600));

	return new Promise((resolve) => {
		/** @type {import("node:http").ClientRequest} */
		let asked;
		let settled = false;
		let live = false;
		let stopped = false;
		/** @type {number} */
		let silenceMs = opening * 1000;
		/** @type {NodeJS.Timeout | undefined} */
		let silence;
		/** What the door said about delivery in its first frame, so every later event is read the same way. */
		const start = { truncated: false };
		/** Frames in, one at a time: a chunk boundary is not a frame boundary. */
		let buffered = "";

		/** @param {Refused | Dead} answer */
		const stopWith = (answer) => {
			if (settled) return;
			settled = true;
			clearTimeout(silence);
			signal?.removeEventListener("abort", abort);
			asked?.destroy();
			resolve(answer);
		};
		/** The stream is over after it was open. Never a second time, and never a resolve: an opening is one answer. */
		/** @param {Refused | Dead} answer */
		const endWith = (answer) => {
			if (stopped) return;
			stopped = true;
			settled = true;
			clearTimeout(silence);
			signal?.removeEventListener("abort", abort);
			asked?.destroy();
			hands.onEnd?.(answer);
		};
		/** A connection that says nothing is not a connection: the door promised a heartbeat and this is the bound on it. */
		const waitAgain = () => {
			if (stopped) return;
			clearTimeout(silence);
			silence = setTimeout(() => {
				endWith({ kind: "dead", why: "the stream said nothing for " + Math.round(silenceMs / 1000) + "s (it is not there)" });
			}, silenceMs);
			silence.unref?.();
		};
		/** @param {string} frame One SSE frame's body, its data lines joined. */
		const oneFrame = (frame) => {
			/** @type {any} */
			let told;
			try {
				told = JSON.parse(frame);
			} catch {
				// NOT A FRAME THIS PACKAGE KNOWS: the extension says a client ignores what it does not understand, and a
				// stream that died on one unknown line would be a stream that cannot be extended.
				return;
			}
			const params = told?.params;
			if (typeof params !== "object" || params === null) return;
			if (told.method === "notifications/events/active") {
				const granted = typeof params.heartbeatMs === "number" && params.heartbeatMs > 0 ? params.heartbeatMs : 0;
				if (granted > 0) silenceMs = granted * SILENCE;
				start.truncated = params.truncated === true;
				// THE DOOR'S GRANT IS WHAT IS USED, and not what was asked for: the extension says so in that field's words.
				waitAgain();
				if (!live) {
					live = true;
					settled = true;
					signal?.removeEventListener("abort", abort);
					resolve({ kind: "open", stop });
				}
				hands.onActive?.({
					cursor: typeof params.cursor === "string" ? params.cursor : null,
					truncated: start.truncated,
					heartbeatMs: granted,
				});
				return;
			}
			if (told.method === "notifications/events/event") {
				const event = oneEvent(params);
				if (event === undefined) return;
				waitAgain();
				hands.onEvent?.(event, start);
				return;
			}
			if (told.method === "notifications/events/heartbeat") {
				waitAgain();
				hands.onHeartbeat?.(typeof params.cursor === "string" ? params.cursor : null);
				return;
			}
			if (told.method === "notifications/events/terminated") {
				// THE DOOR ENDED THIS SUBSCRIPTION AND SAID WHY. A new one starts at the cursor this caller kept, so it is
				// "dead" and not a refusal: it is not a door that lacks the verb.
				endWith({ kind: "dead", why: trouble(params.error?.message, "the door ended the stream") });
			}
			// notifications/events/error is recoverable and the extension says the stream stays open: nothing to do, and
			// deliberately nothing printed, because a chat is not the place for a door's internal trouble.
		};
		const abort = () => stopWith({ kind: "dead", why: "the session closed" });

		asked = request(
			{
				socketPath: where.door,
				path: "/events/stream",
				method: "POST",
				headers: { "content-type": "application/json", accept: "text/event-stream", "content-length": Buffer.byteLength(said), ...(where.headers ?? {}) },
			},
			(answer) => {
				const status = answer.statusCode ?? 0;
				if (status >= 400 && status < 600) {
					/** @type {Buffer[]} */
					const body = [];
					let size = 0;
					const decide = () => {
						/** @type {any} */
						let parsed;
						try {
							parsed = JSON.parse(Buffer.concat(body).toString("utf8"));
						} catch {
							parsed = undefined;
						}
						const why = trouble(parsed?.error, "the door answered " + status);
						if (TRANSIENT.has(status)) stopWith({ kind: "dead", why, credential: status === 401 || status === 403 });
						else if (status >= 500) stopWith({ kind: "dead", why });
						else stopWith({ kind: "refused", why });
					};
					answer.on("data", (part) => {
						size += part.length;
						if (size > 64 * 1024) answer.destroy();
						else body.push(part);
					});
					answer.on("error", decide);
					answer.on("end", decide);
					return;
				}
				waitAgain();
				answer.setEncoding("utf8");
				answer.on("data", (part) => {
					buffered += part;
					// A FRAME ENDS AT A BLANK LINE, whatever line ending the door chose to use.
					for (;;) {
						const at = buffered.search(/\r?\n\r?\n/);
						if (at < 0) break;
						const ended = buffered.slice(at).match(/^\r?\n\r?\n/);
						const frame = buffered.slice(0, at);
						buffered = buffered.slice(at + (ended === null ? 0 : ended[0].length));
						const data = frame
							.split(/\r?\n/)
							.filter((line) => line.startsWith("data:"))
							.map((line) => line.slice(5).replace(/^ /, ""))
							.join("\n");
						// A COMMENT (":") or a frame with no data is SSE's own keepalive and carries nothing.
						if (data !== "") oneFrame(data);
					}
				});
				answer.on("error", () => endWith({ kind: "dead", why: "the stream was cut off" }));
				answer.on("end", () => endWith({ kind: "dead", why: "the stream ended" }));
			},
		);
		asked.on("error", (error) => {
			const code = /** @type {NodeJS.ErrnoException} */ (error).code;
			const why = code === "ENOENT" || code === "ECONNREFUSED" ? "the feed's door for agents is not there" : trouble(error instanceof Error ? error.message : String(error), "the stream could not be opened");
			if (live) endWith({ kind: "dead", why });
			else stopWith({ kind: "dead", why });
		});
		/** Ends this stream. The cursor the last callback named is where the next one starts. */
		function stop() {
			if (stopped) return;
			stopped = true;
			settled = true;
			clearTimeout(silence);
			signal?.removeEventListener("abort", abort);
			asked?.destroy();
		}
		if (signal) {
			if (signal.aborted) abort();
			else signal.addEventListener("abort", abort, { once: true });
		}
		asked.end(said);
	});
}

/**
 * The names this door knows the person by (a `health` read). Empty when it does not answer: a caller then says what it
 * can without a name, and asks again later. Never throws, and it ends at its own deadline like a question does.
 *
 * @param {string} door A socket's path.
 * @param {AbortSignal} [signal]
 * @param {number} [timeoutSeconds]
 * @returns {Promise<string[]>}
 */
export function names(door, signal, timeoutSeconds = 10) {
	const bounded = Math.max(1, Math.min(timeoutSeconds, 60));
	return new Promise((resolve) => {
		let settled = false;
		/** @type {NodeJS.Timeout | undefined} */
		let deadline;
		/** @type {(() => void) | undefined} */
		let aborted;
		/** @param {string[]} answer */
		const end = (answer) => {
			if (settled) return;
			settled = true;
			clearTimeout(deadline);
			if (aborted !== undefined) signal?.removeEventListener("abort", aborted);
			asked?.destroy();
			resolve(answer);
		};
		deadline = setTimeout(() => end([]), bounded * 1000);
		deadline.unref?.();
		const asked = request({ socketPath: door, path: "/health", method: "GET" }, (answer) => {
			if ((answer.statusCode ?? 0) !== 200) {
				// Nothing to read: a door that doesn't answer `health` knows no names, which is not an error here.
				answer.destroy();
				end([]);
				return;
			}
			/** @type {Buffer[]} */
			const parts = [];
			let size = 0;
			answer.on("data", (part) => {
				size += part.length;
				if (size > 1024 * 1024) end([]);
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
		asked.on("error", () => end([]));
		if (signal) {
			aborted = () => end([]);
			if (signal.aborted) aborted();
			else signal.addEventListener("abort", aborted, { once: true });
		}
		asked.end();
	});
}
