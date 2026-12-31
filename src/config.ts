/**
 * config.ts — the file that switches the listener on, and the only place a place is named.
 *
 * THE PACKAGE HOLDS NO ADDRESS, NO TOKEN AND NO WORDS OF ANYONE'S. Two halves, and they are the two
 * halves of what a listener needs:
 *
 *   servers   WHERE: a name, an address, and how to authenticate to it. A server is an ADAPTER, so
 *             a second one (GitHub's CI runs and pull requests, say) is an entry here and nothing
 *             else anywhere.
 *   triggers  WHAT STARTS AN AGENT: a `{type: "event", server, event}` record (src/trigger.ts), the
 *             name a person and the transcript call it, the line the chat is given, and the two
 *             numbers the waiting question is asked with.
 *
 * Read from <agent dir>/scheduled-work.json — the same directory convention pi-background-work uses
 * for its own background-work.json (PI_CODING_AGENT_DIR when set, else ~/.pi/agent). No file, no
 * listener: installing the package changes nothing at all until something is named.
 *
 * A CONFIG THAT IS WRONG SAYS SO AND DOES NOTHING ELSE. Every failure here is a warning beside the
 * rest of the file, never a throw: a listener that a typo can crash would take the session's start
 * with it, and a session that will not start is worse than one that is not listening.
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { sliceOf } from "./clock.mjs";
import type { EventTrigger, Trigger } from "./trigger.js";
import { isEventTrigger } from "./trigger.js";

/** Where a source is, and how it is authenticated. An adapter, named by a trigger. */
export interface Server {
	/** The address that answers an `events/poll`. */
	url: string;
	/** Sent with every poll. A value of `file:<path>` or `env:<NAME>` is a secret's address. */
	headers: Record<string, string>;
	/** Merged into every poll's body, after the event shape's own fields. */
	body: Record<string, unknown>;
}

/** One thing watched: what starts an agent, what the chat is told, and how the question is asked. */
export interface WatchConfig {
	trigger: EventTrigger;
	server: Server;
	/** What the person and the transcript call it: "Home updates" and the like. */
	name: string;
	/** The line put in the chat when the server has news. `{name}` is replaced. */
	say: string;
	/**
	 * The person whose sign-in this server knows. Their words come with the event and count as theirs. Without it a
	 * server only brings news, whatever it says of who wrote it.
	 */
	owner?: string;
	/** How to answer one of their lines, for the agent. `{id}` is replaced. */
	answer?: string;
	/** Seconds each question is asked to be held. The server may hold less. */
	hold: number;
	/** Seconds before a question with no answer counts as a dead line. */
	timeoutSeconds: number;
	/** Cap on the events one answer may carry. */
	maxEvents: number;
}

export interface WatchConfigResult {
	watch: WatchConfig[];
	warnings: string[];
}

const CONFIG_FILE = "scheduled-work.json";
/** AbortSignal.timeout accepts no more than 2^31-1 ms; an hour is far past any real hold. */
const MAX_TIMEOUT_SECONDS = 3600;

const DEFAULTS = {
	hold: 20,
	maxEvents: 50,
};

export function agentDirectory(): string {
	const envDir = process.env.PI_CODING_AGENT_DIR;
	if (!envDir) return join(homedir(), ".pi", "agent");
	return envDir === "~" || envDir.startsWith("~/") ? join(homedir(), envDir.slice(1)) : envDir;
}

export function configPath(): string {
	return join(agentDirectory(), CONFIG_FILE);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function number(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function text(value: unknown, fallback: string): string {
	return typeof value === "string" && value.trim() !== "" ? value : fallback;
}

function readServers(raw: unknown, warnings: string[]): Map<string, Server> {
	const servers = new Map<string, Server>();
	if (raw === undefined) return servers;
	if (!isRecord(raw)) {
		warnings.push('"servers" must be an object of name -> { url, headers }.');
		return servers;
	}
	for (const [name, value] of Object.entries(raw)) {
		if (!isRecord(value)) {
			warnings.push(`servers.${name}: expected an object with a "url".`);
			continue;
		}
		const url = typeof value.url === "string" ? value.url.trim() : "";
		if (!/^https?:\/\//.test(url)) {
			warnings.push(`servers.${name}: "url" must be an http or https address.`);
			continue;
		}
		const headers: Record<string, string> = {};
		if (value.headers !== undefined && !isRecord(value.headers)) {
			warnings.push(`servers.${name}: "headers" must be an object of name -> value, so none is sent.`);
		} else if (isRecord(value.headers)) {
			for (const [header, sent] of Object.entries(value.headers)) {
				if (typeof sent === "string") headers[header] = sent;
				else warnings.push(`servers.${name}: the header ${header} is not a string, so it is left out.`);
			}
		}
		// A FIELD THIS FILE CANNOT READ IS SAID AND DROPPED, never silently ignored (this file's own
		// rule; a reader found two of them doing it on 2026-12-25).
		if (value.body !== undefined && !isRecord(value.body)) {
			warnings.push(`servers.${name}: "body" must be an object, so nothing extra is sent.`);
		}
		servers.set(name, { url, headers, body: isRecord(value.body) ? (value.body as Record<string, unknown>) : {} });
	}
	return servers;
}

/** Whether nobody on the way can write: https, or this computer. */
function safe(address: string): boolean {
	try {
		const { protocol, hostname } = new URL(address);
		return protocol === "https:" || (protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(hostname));
	} catch {
		return false;
	}
}

function oneWatch(entry: unknown, at: number, servers: Map<string, Server>, warnings: string[]): WatchConfig | undefined {
	const where = `triggers[${at}]`;
	if (!isRecord(entry)) {
		warnings.push(`${where}: expected an object.`);
		return undefined;
	}
	const trigger = entry as unknown as Trigger;
	if (typeof trigger.type !== "string") {
		warnings.push(`${where}: every trigger says what starts it ("type").`);
		return undefined;
	}
	if (!isEventTrigger(trigger)) {
		// SAID ONCE, and nothing else is done: a time belongs to a chat (src/trigger.ts).
		warnings.push(`${where}: a "${trigger.type}" trigger can't be written here; only "event" can. For a time, ask for a schedule in the chat.`);
		return undefined;
	}
	const name = text(entry.name, trigger.event);
	if (!trigger.event) {
		warnings.push(`${where} (${name}): an event trigger names its event.`);
		return undefined;
	}
	const server = servers.get(trigger.server);
	if (!server) {
		warnings.push(`${where} (${name}): no server is named "${trigger.server}" under "servers".`);
		return undefined;
	}
	const hold = number(entry.hold, DEFAULTS.hold);
	const owner = text(entry.owner, "").replace(/\s+/g, " ").trim();
	if (owner !== "" && !safe(server.url)) {
		// Whoever stands on the way could write in their name.
		warnings.push(`${where} (${name}): a server that brings somebody's words is asked over https, so it isn't asked.`);
		return undefined;
	}
	return {
		trigger,
		server,
		name,
		say: text(entry.say, `Something happened in {name}.`),
		...(owner === "" ? {} : { owner }),
		...(typeof entry.answer === "string" && entry.answer.trim() !== "" ? { answer: entry.answer } : {}),
		hold,
		// A DEAD LINE IS NOTICED INSIDE THE HOLD PLUS A FEW SECONDS, and the few seconds are here: a
		// question a server never answers is what a dropped connection looks like. The ceiling is an
		// hour because AbortSignal.timeout refuses a delay it cannot represent, and a number that
		// large in a config file is a typo rather than a wish (a reader's finding, 2026-12-25).
		timeoutSeconds: Math.min(number(entry.timeoutSeconds, hold + 5), MAX_TIMEOUT_SECONDS),
		// The events extension's own poll says maxEvents is at least 1; a 0 here would ask for
		// nothing and be answered with nothing for ever.
		maxEvents: Math.max(1, number(entry.maxEvents, DEFAULTS.maxEvents)),
	};
}

export function readConfig(path = configPath()): WatchConfigResult {
	const warnings: string[] = [];
	if (!existsSync(path)) return { watch: [], warnings };
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(path, "utf-8"));
	} catch (error) {
		return { watch: [], warnings: [`Ignoring ${path}: ${error instanceof Error ? error.message : String(error)}`] };
	}
	const { slice, wrong } = sliceOf(agentDirectory());
	if (wrong !== undefined) warnings.push(`${path}: ${wrong}`);
	// A file that only names the slice listens to nothing.
	if (slice !== undefined && isRecord(parsed) && parsed.triggers === undefined) return { watch: [], warnings };
	if (!isRecord(parsed) || !Array.isArray(parsed.triggers)) {
		return { watch: [], warnings: [...warnings, `Ignoring ${path}: expected an object with a "triggers" list.`] };
	}
	const servers = readServers(parsed.servers, warnings);
	const watch: WatchConfig[] = [];
	parsed.triggers.forEach((entry, at) => {
		const one = oneWatch(entry, at, servers, warnings);
		if (one) watch.push(one);
	});
	return { watch, warnings };
}
