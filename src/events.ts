/**
 * events.ts — the event shape, and the ONLY place this package says what an event looks like.
 *
 * TAKEN, NOT WRITTEN. These declarations are the MCP Events extension's beta wire types, copied
 * field for field from github.com/modelcontextprotocol/ext-events at commit 8307335b0eb835ea,
 * schema/beta/schema.ts (Apache-2.0, "Events extension wire types for specification/beta/events/
 * events.mdx"), so that what wakes an agent here and what wakes it in any other harness are the
 * same record. The released specification remains normative; when that repo changes, this file
 * changes with it and in one commit, which is why nothing else in this package declares a field
 * name of its own. What is left out is what this package does not use: the JSON-RPC envelopes, the
 * push/webhook variants, the event TYPE catalogue and the subscription capability.
 *
 * Read the three fields that carry the design:
 *   - eventId  is stable per upstream event, so THE SAME EVENT TWICE IS DROPPED by whoever keeps a
 *              set of the ids it has already woken for.
 *   - cursor   is a SUBSCRIPTION POSITION AND IS OPAQUE: this package never parses it, only hands
 *              back what a door gave it. null means "now": nothing is replayed.
 *   - truncated says that delivery started later than the cursor the caller held, so events were
 *              skipped. It is a fact for the listener to say out loud, never something to hide.
 *
 * ONE DEVIATION, DELIBERATE AND MARKED HERE. The extension's events/poll has no "hold this question
 * open" parameter: a client polls. The door this package asks holds the question instead, because
 * a laptop on a phone hotspot polling every second is a second of radio every second. The request
 * therefore carries `hold` (seconds) beside the poll parameters, and a door that does not know the
 * word ignores it - which is a poll, exactly as the extension describes.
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
