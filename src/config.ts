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
 * TWO FILES, AS PI HAS THEM: <agent dir>/scheduled-work.json for every project, and .pi/scheduled-work.json in the
 * session's folder for that one. They are put together as pi does it with its two mcp.json: a server or a trigger of
 * the project replaces the one of the same name, whole. `slice` counts only in the first, because one timer runs every
 * chat's schedules. No file, no listener: installing the package changes nothing at all until something is named.
 *
 * A PROJECT'S FILE CAN COME FROM SOMEBODY ELSE, and a token of the person's must never go where that file says. So a
 * server in it has no address and no file of its own: it names a variable, and the person's own environment says which
 * address that is. ctx.isProjectTrusted() is asked too, but it can't carry this alone: pi asks nobody about a folder
 * that has only this file in its .pi, and calls it trusted. And nothing here starts by itself: a person types /listen.
 *
 * A CONFIG THAT IS WRONG SAYS SO AND DOES NOTHING ELSE. Every failure here is a warning beside the
 * rest of the file, never a throw: a listener that a typo can crash would take the session's start
 * with it, and a session that will not start is worse than one that is not listening.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_DIR_NAME, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { sliceOf } from "./clock.mjs";
import type { EventTrigger, Trigger } from "./trigger.js";
import { isEventTrigger } from "./trigger.js";
import { filled } from "./values.js";

/** Where a source is, and how it is authenticated. An adapter, named by a trigger. */
export interface Server {
	/** The address that answers an `events/poll`. */
	url: string;
	/** Sent with every poll, each as src/values.ts fills it then: a secret's place, never the secret. */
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
	/** Servers that wait for a variable the person hasn't set. Not a mistake: a project's file is for everybody in it. */
	unset: string[];
}

/** What a session says of its project: where it is, and whether pi trusts it. */
export type Project = Pick<ExtensionContext, "cwd" | "isProjectTrusted">;

const CONFIG_FILE = "scheduled-work.json";
/** AbortSignal.timeout accepts no more than 2^31-1 ms; an hour is far past any real hold. */
const MAX_TIMEOUT_SECONDS = 3600;

const DEFAULTS = {
	hold: 20,
	maxEvents: 50,
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function number(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function text(value: unknown, fallback: string): string {
	return typeof value === "string" && value.trim() !== "" ? value : fallback;
}

/** One reference and nothing around it: then whoever wrote the file chose no part of the address. */
const ONLY_A_VARIABLE = /^\$\{[A-Za-z_][A-Za-z0-9_]*\??\}$/;

/** By name. One that waits for a variable is there as the variable's name, one that was refused as undefined. */
type Servers = Map<string, Server | string | undefined>;

/** Adds a file's servers to `servers`. A refused one leaves what the file before it said. */
function readServers(raw: unknown, ofProject: boolean, servers: Servers, warnings: string[]): void {
	if (raw === undefined) return;
	if (!isRecord(raw)) {
		warnings.push('"servers" must be an object of name -> { url, headers }.');
		return;
	}
	for (const [name, value] of Object.entries(raw)) {
		if (!servers.has(name)) servers.set(name, undefined);
		if (!isRecord(value)) {
			warnings.push(`servers.${name}: expected an object with a "url".`);
			continue;
		}
		const written = typeof value.url === "string" ? value.url.trim() : "";
		if (ofProject && !ONLY_A_VARIABLE.test(written)) {
			warnings.push(`servers.${name}: in a project's file "url" is a variable and nothing else, like \${HOME_FEED_URL?}, so that each person names their own address. It isn't asked.`);
			continue;
		}
		const address = filled(written);
		if (address.kind === "unset") {
			// Somebody who hasn't set it goes on with a server of that name in their own file.
			if (address.optional) servers.set(name, servers.get(name) ?? address.name);
			else warnings.push(`servers.${name}: the variable ${address.name} isn't set, so it isn't asked.`);
			continue;
		}
		const url = address.kind === "value" ? address.value : "";
		if (!/^https?:\/\//.test(url) || !URL.canParse(url)) {
			warnings.push(`servers.${name}: "url" must be an http or https address.`);
			continue;
		}
		const headers: Record<string, string> = {};
		if (value.headers !== undefined && !isRecord(value.headers)) {
			warnings.push(`servers.${name}: "headers" must be an object of name -> value, so none is sent.`);
		} else if (isRecord(value.headers)) {
			for (const [header, sent] of Object.entries(value.headers)) {
				if (typeof sent === "string" && ofProject && sent.startsWith("file:")) warnings.push(`servers.${name}: a project's file can't name a file of yours, so the header ${header} is left out. Name a variable, like \${HOME_FEED_TOKEN?}.`);
				else if (typeof sent === "string") headers[header] = sent;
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

function oneWatch(entry: unknown, where: string, servers: Servers, warnings: string[], unset: string[]): WatchConfig | undefined {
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
	if (typeof server === "string") {
		unset.push(`${name}: ${server} isn't set`);
		return undefined;
	}
	if (!server) {
		// Why it was refused has been said.
		if (!servers.has(trigger.server)) warnings.push(`${where} (${name}): no server is named "${trigger.server}" under "servers".`);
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

/** A file's object, {} when there is none, undefined when it can't be read. */
function readFile(path: string, warnings: string[]): Record<string, unknown> | undefined {
	if (!existsSync(path)) return {};
	try {
		const parsed: unknown = JSON.parse(readFileSync(path, "utf-8").replace(/^\uFEFF/, ""));
		if (isRecord(parsed) && (parsed.triggers === undefined || Array.isArray(parsed.triggers))) return parsed;
		warnings.push(`Ignoring ${path}: expected an object, with "triggers" as a list.`);
	} catch (error) {
		warnings.push(`Ignoring ${path}: ${error instanceof Error ? error.message : String(error)}`);
	}
	return undefined;
}

export function readConfig(project: Project): WatchConfigResult {
	const warnings: string[] = [];
	const unset: string[] = [];
	const servers: Servers = new Map();
	const triggers = new Map<string, { entry: unknown; where: string }>();
	const own = join(getAgentDir(), CONFIG_FILE);
	for (const { path, ofProject } of [
		{ path: own, ofProject: false },
		{ path: join(project.cwd, CONFIG_DIR_NAME, CONFIG_FILE), ofProject: true },
	]) {
		if (ofProject && !project.isProjectTrusted()) {
			if (existsSync(path)) warnings.push(`Ignoring ${path}: this project isn't trusted (/trust).`);
			continue;
		}
		const found: string[] = [];
		const parsed = readFile(path, warnings);
		if (ofProject && parsed?.slice !== undefined) found.push(`"slice" counts only in ${own}, because one timer runs every chat's schedules.`);
		if (!ofProject) {
			const { wrong } = sliceOf(getAgentDir());
			if (wrong !== undefined) found.push(wrong);
		}
		readServers(parsed?.servers, ofProject, servers, found);
		const here = new Set<string>();
		for (const [at, entry] of (Array.isArray(parsed?.triggers) ? parsed.triggers : []).entries()) {
			const name = isRecord(entry) ? text(entry.name, text(entry.event, "")) : "";
			const where = `${path}: triggers[${at}]`;
			// What a chat has of a source is kept under its name.
			if (name !== "" && here.has(name)) found.push(`two triggers are called "${name}", so the second is left out. Give it a "name".`);
			else triggers.set(name === "" ? where : name, { entry, where });
			here.add(name);
		}
		warnings.push(...found.map((one) => `${path}: ${one}`));
	}
	const watch = [...triggers.values()].flatMap(({ entry, where }) => oneWatch(entry, where, servers, warnings, unset) ?? []);
	return { watch, warnings, unset };
}
