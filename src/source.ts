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

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Server, WatchConfig } from "./config.js";
import type { EventCursor, EventOccurrence, PollEventsParams, PollEventsResult } from "./events.js";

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

function expand(path: string): string {
	return path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : path;
}

/**
 * A header's value, or the secret it points at.
 *
 * A TOKEN IN THE CONFIG FILE IS A TOKEN IN A FILE THAT IS READ TO BE EDITED: "file:<path>" keeps the
 * credential where the tool that owns it already keeps it, and "env:<NAME>" keeps it out of every
 * file. A value that is neither is sent as it is written.
 */
export function resolve(value: string): string {
	const file = value.startsWith("file:") ? expand(value.slice("file:".length)) : "";
	if (file) {
		try {
			return readFileSync(file, "utf-8").trim();
		} catch {
			return "";
		}
	}
	if (value.startsWith("env:")) return process.env[value.slice("env:".length)] ?? "";
	return value;
}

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

/** Answers that say nothing about whether this address holds questions. */
const TRANSIENT = new Set([401, 403, 408, 425, 429]);

function count(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

export async function poll(config: WatchConfig, cursor: EventCursor, signal: AbortSignal, asks: Pick<PollEventsParams, "hold" | "maxAgeMs" | "delivered" | "chat"> = {}): Promise<Answer> {
	const headers: Record<string, string> = { "content-type": "application/json" };
	for (const [name, value] of Object.entries(config.server.headers)) {
		const sent = resolve(value);
		if (sent === "" && (value.startsWith("file:") || value.startsWith("env:"))) {
			// A SECRET THAT COULD NOT BE READ IS NOT AN EMPTY HEADER: it is a line that may come back
			// by itself (the file written later, the variable set later), so this is a dead poll and
			// not a refused one - and it says so once, in its own words.
			return { kind: "dead", why: `the secret ${value} could not be read`, credential: true };
		}
		headers[name] = sent;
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
		const why = error instanceof Error ? error.message : String(error);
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
