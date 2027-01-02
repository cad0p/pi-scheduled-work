/**
 * events.ts — the event shape, and the ONLY place this package says what an event looks like.
 *
 * TAKEN, NOT WRITTEN. These declarations are the MCP Events extension's beta wire types, copied
 * field for field from github.com/modelcontextprotocol/ext-events, schema/beta/schema.ts, read from
 * its main branch on 2026-12-25 (the file's own sha256 that day: 8307335b0eb835ea...). The repo is
 * young enough that a COMMIT PIN WOULD BE A CLAIM THIS PACKAGE CANNOT CHECK, so the date and the
 * bytes are named instead: that source file is Apache-2.0 ("Events extension wire types for
 * specification/beta/events/events.mdx") and the released specification remains normative. When
 * that schema changes, this file changes with it in one commit, which is why nothing else in this
 * package declares a field name of its own. What is left out is what this package does not use:
 * the JSON-RPC envelopes, the webhook variant, the event TYPE catalogue, the subscription
 * capability, and the optional per-occurrence `_meta` (this package reads no metadata). The
 * PUSH half is here since 2027-01-02 (src/source.ts's stream, and src/feed.mjs's): a door that
 * holds a question can be told a line the moment it is written, which a poll cannot.
 *
 * Read the three fields that carry the design:
 *   - eventId  is stable per upstream event, so THE SAME EVENT TWICE IS DROPPED by whoever keeps a
 *              set of the ids it has already woken for.
 *   - cursor   is a SUBSCRIPTION POSITION AND IS OPAQUE: this package never parses it, only hands
 *              back what a door gave it. null means "now": nothing is replayed.
 *   - truncated says that delivery started later than the cursor the caller held, so events were
 *              skipped. It is a fact for the listener to say out loud, never something to hide.
 *
 * THREE DEVIATIONS, DELIBERATE AND MARKED HERE.
 *
 * ONE: the extension's events/poll has no "hold this question open" parameter - a client polls. The
 * door this package asks holds the question instead, because a laptop on a phone hotspot polling
 * every second is a second of radio every second. The request therefore carries `hold` (seconds)
 * beside the poll parameters, and a door that does not know the word ignores it, which is a poll
 * exactly as the extension describes.
 *
 * TWO: `nextPollMs` is REQUIRED in the extension's result and optional here, because a door that
 * held the question has no "come back in a while" to name, and a required field would then be a
 * number invented to satisfy a type. A caller reads it as 0 when it is absent, which is what an
 * immediate next poll is.
 *
 * THREE: `delivered` names the events that are in the chat now, and `chat` that chat, so that whoever
 * wrote one can see that it was read. The extension has no word for that; a door that doesn't know it
 * ignores it.
 */

/** A subscription position. `null` means "now": nothing is replayed. */
export type EventCursor = string | null;

/** One occurrence of an event. */
export interface EventOccurrence {
	/** Stable identifier of the upstream event, for deduplication within a subscription. */
	eventId: string;

	/** Event type name. */
	name: string;

	/** When the event occurred, as an ISO 8601 instant. */
	timestamp: string;

	/** Payload that conforms to the event type's `payloadSchema`. */
	data: { [key: string]: unknown };

	/** The position after this event. */
	cursor?: string;
}

/** `events/poll`'s parameters, and the two fields this package adds on the wire. */
export interface PollEventsParams {
	/** Event type name. */
	name: string;

	/** Subscription arguments, valid against the event type's `inputSchema`. */
	arguments?: { [key: string]: unknown };

	/** Where to start. Absent is the same as `null`: start from now. */
	cursor?: EventCursor;

	/**
	 * Do not replay events older than this many milliseconds after "now". The extension ignores it
	 * when `cursor` is `null`; a door may honour it there instead, which is how a session that
	 * opens a minute after a line was written still hears about it.
	 */
	maxAgeMs?: number;

	/** Cap on the number of events returned. */
	maxEvents?: number;

	/** Seconds the door is asked to hold the question for when there is nothing to deliver. */
	hold?: number;

	/** The events that are in the chat now. */
	delivered?: string[];

	/** The chat they are in: its session id. */
	chat?: string;
}

/**
 * `events/stream`'s parameters: a subscription's own fields and one this package's doors add.
 *
 * The extension's push request has no "hold this question open" parameter, for the reason the
 * poll's deviation ONE gives: a STREAM is the connection, so there is nothing to hold. `heartbeatMs`
 * is the extension's own suggestion, and the door's GRANT on the active notification is what counts.
 */
export interface StreamEventsParams {
	/** Event type name. */
	name: string;

	/** Subscription arguments, valid against the event type's `inputSchema`. */
	arguments?: { [key: string]: unknown };

	/** Where to start. Absent is the same as `null`: start from now. */
	cursor?: EventCursor;

	/**
	 * Do not replay events older than this many milliseconds. The extension ignores it when the
	 * cursor is `null`; a door may honour it there instead, and it says so on the active
	 * notification with `truncated`.
	 */
	maxAgeMs?: number;

	/** Suggested heartbeat interval in milliseconds. The server's grant is authoritative. */
	heartbeatMs?: number;
}

/**
 * `notifications/events/active`'s params: what a door says first, and again after a gap.
 *
 * Its CURSOR is the position delivery starts from, so a stream that is told "nothing yet" still
 * leaves its caller able to resume without having lost what happened in between.
 */
export interface EventsActiveParams {
	/** The position delivery starts from. */
	cursor: EventCursor;

	/** True when delivery started later than the supplied cursor: events were skipped. */
	truncated: boolean;

	/** The granted heartbeat interval in milliseconds. */
	heartbeatMs: number;
}

/**
 * `notifications/events/heartbeat`'s params: the place the door has looked up to.
 *
 * It is a KEEPALIVE AND A POSITION AT ONCE (the extension's own words): a caller may resume from
 * it, and a missing one is how a caller notices that the connection is not there.
 */
export interface EventsHeartbeatParams {
	/** The position the server has checked up to. */
	cursor: EventCursor;
}

/** What an `events/poll` answers. */
export interface PollEventsResult {
	events: EventOccurrence[];

	/** The position after the returned events. The client persists it, opaquely. */
	cursor: EventCursor;

	/** True when delivery started later than the supplied cursor: events were skipped. */
	truncated: boolean;

	/** True when more events are available now: poll again immediately. */
	hasMore: boolean;

	/** Suggested wait before the next poll, in milliseconds, when `hasMore` is false. */
	nextPollMs?: number;
}
