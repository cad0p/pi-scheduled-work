/**
 * source.ts — ask a server for events, in the event shape, and read nothing of its own.
 *
 * THE QUESTION IS THE SAME ONE EVERY TIME: an `events/poll` for one event type from a cursor, and
 * the cursor is the one thing this package never looks inside. Everything it reads out of an answer
 * is a field of the MCP Events extension's own result (src/events.ts): the events, the cursor that
 * replaces the one it sent, `truncated`, `hasMore` and `nextPollMs`. It knows no vocabulary of any
 * particular door, so a door is free to be pc-feed, a GitHub adapter or a real MCP server later.
 *
 * THREE ANSWERS, AND THEY ARE NOT THE SAME THING:
 *   answered - it said something, even if that something is "nothing yet". The cursor moves to what
 *              it named, if it named one.
 *   refused  - a 4xx. This address does not answer an events/poll at all, which is what a door that
 *              has not been given this feature says. The listener STAYS QUIET: never a retry, never
 *              a wake (main's words: an older feed must give a clean "not supported").
 *   dead     - no answer: a drop, a timeout, a 5xx, a body that is not JSON. The listener waits and
 *              asks again, which is the normal case on a laptop on a phone hotspot.
 */

import type { Server, WatchConfig } from "./config.js";
import type { EventCursor, EventOccurrence, EventsActiveParams, PollEventsParams, PollEventsResult, StreamEventsParams } from "./events.js";
import { filled } from "./values.js";

export interface Answered extends PollEventsResult {
	kind: "answered";
	/** How long the answer took, so the caller can wait out a hold the server did not take. */
	elapsedMs: number;
}

export interface Refused {
	kind: "refused";
	why: string;
}

export interface Dead {
	kind: "dead";
	why: string;
	/** True when a credential was missing or refused: worth one notice, and worth retrying. */
	credential?: boolean;
}

export type Answer = Answered | Refused | Dead;

function oneEvent(raw: unknown): EventOccurrence | undefined {
	if (typeof raw !== "object" || raw === null) return undefined;
	const event = raw as Record<string, unknown>;
	if (typeof event.eventId !== "string" || event.eventId === "") return undefined;
	return {
		...(typeof event.cursor === "string" ? { cursor: event.cursor } : {}),
		eventId: event.eventId,
		name: typeof event.name === "string" ? event.name : "",
		timestamp: typeof event.timestamp === "string" ? event.timestamp : "",
		data: typeof event.data === "object" && event.data !== null && !Array.isArray(event.data)
			? (event.data as { [key: string]: unknown })
			: {},
	};
}

/**
 * A fetch error, with any credential taken out of it. An address may carry one ("http://user:password@..."), and fetch
 * says the whole address back in refusing it; that message is shown in the chat and kept in its file.
 */
const withoutCredential = (text: string) => text.replace(/\/\/(?:[^\s/]*@)+/g, "//…@");

/** Answers that say nothing about whether this address holds questions. */
const TRANSIENT = new Set([401, 403, 408, 425, 429]);

function count(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

/** What a stream says as it arrives, and it is the events extension's own push frames (src/events.ts). */
export interface StreamHands {
	/** The position delivery starts from, and the heartbeat the server granted. */
	onActive?(active: EventsActiveParams): void;
	/** One line, in the order the server wrote them. */
	onEvent?(event: EventOccurrence, opened: { readonly truncated: boolean }): void;
	/** The place the server has looked up to: a cursor to resume from. */
	onHeartbeat?(cursor: EventCursor): void;
	/** The stream stopped after it was open: "dead" is worth a new one from the last cursor. */
	onEnd?(ended: Dead): void;
}

/** An open stream. The cursor the last callback named is where a new one starts. */
export interface Opened {
	kind: "open";
	stop(): void;
}

/** How long a stream may go silent before the connection is called not there: the granted heartbeat, times this. */
const SILENCE = 3;

/**
 * ONE OPEN CONNECTION, AND EVERY LINE PUSHED THE MOMENT ITS WRITE COMMITS (the events extension's
 * events/stream).
 *
 * poll() above is a held QUESTION, and a door can only look at its own store on a clock. This is
 * the extension's own PUSH half: the door is told a line the moment its write commits, so nothing
 * here waits on a clock.
 *
 * THE THREE ANSWERS ARE poll()'s THREE, and they mean the same thing, because a caller must be able
 * to fall back on them: "open" is a door that holds this verb and is holding the connection,
 * "refused" is one that does not have it at all (and the caller polls instead), and "dead" is a
 * fault, worth asking again later.
 */
export async function stream(
	config: WatchConfig,
	cursor: EventCursor,
	signal: AbortSignal,
	asks: Pick<StreamEventsParams, "maxAgeMs">,
	hands: StreamHands,
): Promise<Opened | Refused | Dead> {
	const headers: Record<string, string> = { "content-type": "application/json", accept: "text/event-stream" };
	for (const [name, value] of Object.entries(config.server.headers)) {
		const sent = filled(value);
		if (sent.kind === "value") headers[name] = sent.value;
		else if (sent.kind === "unread" || !sent.optional) {
			return { kind: "dead", why: sent.kind === "unread" ? "the secret in " + sent.path + " could not be read" : "the variable " + sent.name + " isn't set", credential: true };
		}
	}
	const body: StreamEventsParams & Record<string, unknown> = {
		...config.server.body,
		name: config.trigger.event,
		...(config.trigger.args || config.owner ? { arguments: { ...config.trigger.args, ...(config.owner ? { words: true } : {}) } } : {}),
		cursor: cursor === "" ? null : cursor,
		...asks,
	};
	const opening = Math.max(1, Math.min(config.timeoutSeconds, 3600));
	/** A connection that says nothing is not a connection: the door promised a heartbeat and this is its bound. */
	let silenceMs = opening * 1000;
	const whole = new AbortController();
	const closed = () => whole.abort();
	signal.addEventListener("abort", closed, { once: true });

	let response: Response;
	try {
		response = await fetch(config.server.url, {
			method: "POST",
			headers,
			body: JSON.stringify(body),
			redirect: "error",
			signal: AbortSignal.any([whole.signal, AbortSignal.timeout(opening * 1000)]),
		});
	} catch (error) {
		signal.removeEventListener("abort", closed);
		if (signal.aborted) return { kind: "dead", why: "the session closed" };
		return { kind: "dead", why: withoutCredential(error instanceof Error ? error.message : String(error)) };
	}
	if (TRANSIENT.has(response.status)) {
		await response.body?.cancel();
		signal.removeEventListener("abort", closed);
		return { kind: "dead", why: "the server answered " + response.status, credential: response.status === 401 || response.status === 403 };
	}
	if (response.status >= 400 && response.status < 500) {
		await response.body?.cancel();
		signal.removeEventListener("abort", closed);
		return { kind: "refused", why: "the server answered " + response.status + ", so it does not hold this question" };
	}
	if (!response.ok || response.body === null) {
		await response.body?.cancel();
		signal.removeEventListener("abort", closed);
		return { kind: "dead", why: "the server answered " + response.status };
	}

	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	const start = { truncated: false };
	let buffered = "";
	let stopped = false;
	let silence: ReturnType<typeof setTimeout> | undefined;
	const quiet = () => {
		clearTimeout(silence);
		silence = setTimeout(() => {
			void reader.cancel().catch(() => undefined);
			hands.onEnd?.({ kind: "dead", why: "the stream said nothing for " + Math.round(silenceMs / 1000) + "s (it is not there)" });
		}, silenceMs);
	};
	quiet();
	function stop(): void {
		stopped = true;
		clearTimeout(silence);
		signal.removeEventListener("abort", closed);
		void reader.cancel().catch(() => undefined);
		whole.abort();
	}
	// THE READING OUTLIVES THIS CALL: the open answer is handed back by the first frame and the rest arrives through
	// hands. A stream that returned only once it ended would be a poll with extra steps.
	return new Promise<Opened | Refused | Dead>((resolve) => {
		let told = false;
		const pump = async (): Promise<void> => {
			for (;;) {
				const { value, done } = await reader.read();
				if (done) {
					clearTimeout(silence);
					signal.removeEventListener("abort", closed);
					if (!told) resolve({ kind: "dead", why: "the stream ended before it said anything" });
					else hands.onEnd?.({ kind: "dead", why: "the stream ended" });
					return;
				}
				buffered += decoder.decode(value, { stream: true });
				for (;;) {
					const at = buffered.search(/\r?\n\r?\n/);
					if (at < 0) break;
					const blank = buffered.slice(at).match(/^\r?\n\r?\n/);
					const frame = buffered.slice(0, at);
					buffered = buffered.slice(at + (blank === null ? 0 : blank[0].length));
					const said = frame
						.split(/\r?\n/)
						.filter((line) => line.startsWith("data:"))
						.map((line) => line.slice(5).replace(/^ /, ""))
						.join("\n");
					if (said === "") continue;
					let read: unknown;
					try {
						read = JSON.parse(said);
					} catch {
						continue;
					}
					const one = read as { method?: unknown; params?: Record<string, unknown> };
					const params = one.params;
					if (typeof params !== "object" || params === null) continue;
					const method = one.method;
					if (method === "notifications/events/active") {
						const granted = typeof params.heartbeatMs === "number" && params.heartbeatMs > 0 ? params.heartbeatMs : 0;
						if (granted > 0) silenceMs = granted * SILENCE;
						start.truncated = params.truncated === true;
						quiet();
						if (!told) {
							told = true;
							resolve({ kind: "open", stop });
						}
						hands.onActive?.({
							cursor: typeof params.cursor === "string" ? params.cursor : null,
							truncated: start.truncated,
							heartbeatMs: granted,
						});
					} else if (method === "notifications/events/event") {
						const event = oneEvent(params);
						if (event === undefined) continue;
						quiet();
						hands.onEvent?.(event, start);
					} else if (method === "notifications/events/heartbeat") {
						quiet();
						hands.onHeartbeat?.(typeof params.cursor === "string" ? params.cursor : null);
					} else if (method === "notifications/events/terminated") {
						clearTimeout(silence);
						await reader.cancel().catch(() => undefined);
						hands.onEnd?.({ kind: "dead", why: "the server ended the stream" });
						return;
					}
				}
			}
		};
		pump().catch((error: unknown) => {
			clearTimeout(silence);
			if (stopped) return;
			hands.onEnd?.({ kind: "dead", why: withoutCredential(error instanceof Error ? error.message : String(error)) });
		});
	});
}

export async function poll(config: WatchConfig, cursor: EventCursor, signal: AbortSignal, asks: Pick<PollEventsParams, "hold" | "maxAgeMs" | "delivered" | "chat"> = {}): Promise<Answer> {
	const headers: Record<string, string> = { "content-type": "application/json" };
	for (const [name, value] of Object.entries(config.server.headers)) {
		const sent = filled(value);
		if (sent.kind === "value") headers[name] = sent.value;
		else if (sent.kind === "unread" || !sent.optional) {
			// A SECRET THAT COULD NOT BE READ IS NOT AN EMPTY HEADER: it is a line that may come back
			// by itself (the file written later), so this is a dead poll and not a refused one - and it
			// says so once, in its own words.
			return { kind: "dead", why: sent.kind === "unread" ? `the secret in ${sent.path} could not be read` : `the variable ${sent.name} isn't set`, credential: true };
		}
	}
	const body: PollEventsParams & Record<string, unknown> = {
		...config.server.body,
		name: config.trigger.event,
		// Only a source whose person the configuration names is asked for words.
		...(config.trigger.args || config.owner ? { arguments: { ...config.trigger.args, ...(config.owner ? { words: true } : {}) } } : {}),
		cursor,
		maxEvents: config.maxEvents,
		hold: config.hold,
		...asks,
	};
	// AbortSignal.timeout THROWS a RangeError for a delay outside its own bounds, and that throw
	// would happen HERE, outside the try below, ending this watch rather than being reported as a
	// dead line (a reader's finding, 2026-12-25). The clamp in src/config.ts is what keeps it in
	// bounds; there is no second line of defence and this comment is not one.
	const asked = AbortSignal.timeout(Math.max(1, Math.min(config.timeoutSeconds, 3600)) * 1000);
	const startedAt = Date.now();
	let response: Response;
	try {
		response = await fetch(config.server.url, {
			method: "POST",
			headers,
			body: JSON.stringify(body),
			// Another address gets neither the secret nor a say in what the person wrote.
			redirect: "error",
			signal: AbortSignal.any([signal, asked]),
		});
	} catch (error) {
		if (signal.aborted) return { kind: "dead", why: "the session closed" };
		const why = withoutCredential(error instanceof Error ? error.message : String(error));
		return { kind: "dead", why: asked.aborted ? `no answer in ${config.timeoutSeconds}s (the line is dead)` : why };
	}
	if (TRANSIENT.has(response.status)) {
		// A 408, a 425, a 429 or a refused credential says nothing about whether this address holds
		// questions: it is a line having a bad moment, or a secret that has been rotated. Treating
		// those as "no events door here" would end the watch for the session (a reader's finding,
		// 2026-12-25: the listener died with "does not hold this question" and never retried).
		await response.body?.cancel();
		return {
			kind: "dead",
			why: `the server answered ${response.status}`,
			credential: response.status === 401 || response.status === 403,
		};
	}
	if (response.status >= 400 && response.status < 500) {
		await response.body?.cancel();
		return { kind: "refused", why: `the server answered ${response.status}, so it does not hold this question` };
	}
	if (!response.ok) {
		await response.body?.cancel();
		return { kind: "dead", why: `the server answered ${response.status}` };
	}
	let parsed: unknown;
	try {
		parsed = await response.json();
	} catch (error) {
		return { kind: "dead", why: `the answer is not JSON: ${error instanceof Error ? error.message : String(error)}` };
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		return { kind: "dead", why: "the answer is not a JSON object" };
	}
	const answer = parsed as Record<string, unknown>;
	const events = Array.isArray(answer.events) ? answer.events.map(oneEvent).filter((one): one is EventOccurrence => !!one) : [];
	return {
		kind: "answered",
		events,
		// An answer that names no cursor leaves the caller where it was: the extension's own rule is
		// that the cursor in the result REPLACES the one that was sent, and an absent one is not a
		// place this package may invent.
		cursor: typeof answer.cursor === "string" ? answer.cursor : cursor,
		truncated: answer.truncated === true,
		hasMore: answer.hasMore === true,
		nextPollMs: count(answer.nextPollMs, 0),
		elapsedMs: Date.now() - startedAt,
	};
}
