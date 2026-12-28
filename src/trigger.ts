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
 * IN THE CONFIGURATION ONLY "event" RUNS. The other three belong to a chat, so they are made there
 * with the schedule tool (schedules.ts, clock.mjs); written in the configuration, they say so once
 * and do nothing else.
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

/** Declared, and refused in the configuration: what a clock looks like here. */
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
