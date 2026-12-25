/**
 * trigger.ts — WHAT STARTS AN AGENT, written as OpenCode writes it.
 *
 * A trigger is one of three shapes, and they never grow a fourth:
 *
 *     { "type": "event", "server": "home", "event": "home-updates.line", "args": {} }
 *     { "type": "at",    "at": "2026-12-25T19:30:00Z" }
 *     { "type": "every", "every": "15m" }
 *     { "type": "cron",  "cron": "0 9 * * 1", "timezone": "Europe/Dublin" }
 *
 * THIS RELEASE IMPLEMENTS "event" ONLY, and the other three are declared here so that the shape is
 * settled before they are built (they belong to this package: the list, the times, the missed-run
 * rule and the wake for a closed session). A trigger this release cannot run says so once and does
 * nothing else — it never guesses.
 *
 * `server` names an entry in the same configuration's `servers`: that is where a source's address
 * and its way of authenticating live, so a trigger says WHAT to listen to and a server says WHERE.
 * A second adapter (GitHub's CI runs and pull requests, say) is a server and an event name, not a
 * change here.
 */

import type { EventCursor } from "./events.js";

export interface EventTrigger {
	type: "event";
	/** The name of a source in `servers`: "home", "github", ... */
	server: string;
	/** The event type to subscribe to. */
	event: string;
	/** Subscription arguments, if the event type takes any. */
	args?: { [key: string]: unknown };
}

/** Declared, not built: what a clock looks like here. */
export interface AtTrigger {
	type: "at";
	at: string;
}

export interface EveryTrigger {
	type: "every";
	every: string;
}

export interface CronTrigger {
	type: "cron";
	cron: string;
	timezone?: string;
}

export type Trigger = EventTrigger | AtTrigger | EveryTrigger | CronTrigger;

export function isEventTrigger(trigger: Trigger): trigger is EventTrigger {
	return trigger.type === "event";
}

/** Where a listener is in its subscription. Only ever what a door gave back. */
export type Place = EventCursor;
