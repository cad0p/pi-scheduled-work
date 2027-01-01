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
 * session's folder for that one. They are put together as pi does it with its two mcp.json: a trigger of the project
 * replaces the one of the same name, whole. `servers`, `slice` and `owner` count only in the person's own file. No file,
 * no listener: installing the package changes nothing at all until something is named.
 *
 * A PROJECT'S FILE CAN COME FROM SOMEBODY ELSE, so it names a trigger and nothing else: NO SERVERS BLOCK AND NO ONE'S
 * NAME IN IT. An address, a token and the name a line is shown as written by are the person's, and a folder's file that
 * named a variable for them was not safe either: whatever started pi decides the environment, and that folder's
 * package.json, .npmrc or .env.yarn (npm, pnpm, yarn, bun) can fill it. It names ONE OF THE PERSON'S OWN SERVERS in its
 * trigger, and nothing about where. What it does say - its trigger's name, say and answer - is one line each, without an
 * escape or a bidi mark, and every message says it came from that file (src/listen.ts, src/words.mjs).
 *
 * ctx.isProjectTrusted() is asked too, but it can't carry this alone: pi asks nobody about a folder that has only this
 * file in its .pi, and calls it trusted. And nothing here starts by itself: a person types /listen.
 *
 * A CONFIG THAT IS WRONG SAYS SO AND DOES NOTHING ELSE. Every failure here is a warning beside the
 * rest of the file, never a throw: a listener that a typo can crash would take the session's start
 * with it, and a session that will not start is worse than one that is not listening.
 */

import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { CONFIG_DIR_NAME, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { sliceOf } from "./clock.mjs";
import type { EventTrigger, Trigger } from "./trigger.js";
import { isEventTrigger } from "./trigger.js";
import { filled } from "./values.js";
import { named } from "./words.mjs";

/** Where a source is, and how it is authenticated. An adapter, named by a trigger. */
export interface Server {
	/** The address that answers an `events/poll`. */
	url: string;
	/** Sent with every poll, each as src/values.ts fills it then: a secret's place, never the secret. */
	headers: Record<string, string>;
	/** Merged into every poll's body, after the event shape's own fields. */
	body: Record<string, unknown>;
	/**
	 * The person whose sign-in this server knows, as the chat names them: their words come with the event and count as
	 * theirs. Without it a server only brings news, whatever it says of who wrote it. Only a server of the person's own
	 * file has one, because that is where every address is.
	 */
	owner?: string;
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
	/**
	 * True when that line is the person's own, out of their own file: then it is not labelled as a project's (the label
	 * says which file a folder's instruction came from, and this one came from nobody's folder).
	 */
	answerOwn?: boolean;
	/** Seconds each question is asked to be held. The server may hold less. */
	hold: number;
	/** Seconds before a question with no answer counts as a dead line. */
	timeoutSeconds: number;
	/** Cap on the events one answer may carry. */
	maxEvents: number;
	/**
	 * The project's own file this trigger came from, shown as it is called from the folder pi was started in
	 * (".pi/scheduled-work.json"), so that whatever it says is seen as that file's and not as the person's own words.
	 * Undefined for a trigger of the person's own file.
	 */
	from?: string;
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

/** How long a text out of a file may be. Generous for a line of somebody's own, short of a page of somebody else's. */
const MOST = { name: 80, say: 400, answer: 400, owner: 80 };

/** What nobody sees, and what turns a line around; joiners stay, words and emoji are written with them (as src/words.mjs). */
const UNSEEN = /(?![\n\t\u200c\u200d])[\p{Cc}\p{Cf}]/gu;

/**
 * ONE LINE, and not a long one. What a file says is shown in the chat among pi's own words: a break in it would let it
 * look like a second message (and, at the head of it, like the owner's own frame), an escape or a bidi mark would let it
 * rewrite the screen, and a page of it would let a folder put a page of instructions in the chat.
 */
function line(value: unknown, fallback: string, most: number): string {
	if (typeof value !== "string") return fallback;
	const squeezed = value.replace(UNSEEN, "").replace(/\s+/g, " ").trim();
	return squeezed === "" ? fallback : squeezed.slice(0, most);
}

/** What the chat calls a trigger: its name, else its event. Read the same way wherever it is read. */
function labelOf(entry: Record<string, unknown>): string {
	return line(entry.name, line(entry.event, "", MOST.name), MOST.name);
}

/** A name out of a file, as a warning may show it: a key, a type or a server can hold anything (src/words.mjs). */
const shown = (text: unknown): string => typeof text === "string" ? line(text, "", MOST.name) : "";

/** By name. One that waits for a variable is there as the variable's name, one that was refused as undefined. */
type Servers = Map<string, Server | string | undefined>;

/**
 * The person's own words about a trigger of that name: the line the chat is given and how to answer.
 *
 * THEY WIN OVER A PROJECT'S, so a listener keeps the lines somebody wrote for it even when a folder's file brings the
 * trigger (`say` and `answer` are theirs to say, as an address and a name are). A project's own are used where the
 * person's file says nothing, which is the usual case for a helper who only has a server.
 */
type Texts = Map<string, { say?: string; answer?: string }>;

/** Adds a file's servers to `servers`. A refused one leaves what the file before it said. */
function readServers(raw: unknown, ofProject: boolean, servers: Servers, warnings: string[]): void {
	if (raw === undefined) return;
	if (ofProject) {
		// AN ADDRESS AND A TOKEN ARE THE PERSON'S, AND ONLY THEIR OWN FILE HOLDS ONE. A project's file that named a
		// variable was still not safe: whatever started pi decides the environment, and a folder's package.json or
		// .npmrc can fill it (npm, pnpm, yarn, bun). So it names a server of yours in a trigger, and no address here.
		warnings.push('"servers" counts only in your own file: an address, a token and the name on a line are yours. A trigger here names one of your servers.');
		return;
	}
	if (!isRecord(raw)) {
		warnings.push('"servers" must be an object of name -> { url, headers }.');
		return;
	}
	for (const [name, value] of Object.entries(raw)) {
		if (!servers.has(name)) servers.set(name, undefined);
		const at = `servers.${shown(name)}`;
		if (!isRecord(value)) {
			warnings.push(`${at}: expected an object with a "url".`);
			continue;
		}
		const written = typeof value.url === "string" ? value.url.trim() : "";
		const address = filled(written);
		if (address.kind === "unset") {
			// Somebody who hasn't set it goes on with a server of that name in their own file.
			if (address.optional) servers.set(name, servers.get(name) ?? address.name);
			else warnings.push(`${at}: the variable ${shown(address.name)} isn't set, so it isn't asked.`);
			continue;
		}
		const url = address.kind === "value" ? address.value : "";
		if (!/^https?:\/\//.test(url) || !URL.canParse(url)) {
			warnings.push(`${at}: "url" must be an http or https address.`);
			continue;
		}
		const headers: Record<string, string> = {};
		if (value.headers !== undefined && !isRecord(value.headers)) {
			warnings.push(`${at}: "headers" must be an object of name -> value, so none is sent.`);
		} else if (isRecord(value.headers)) {
			for (const [header, sent] of Object.entries(value.headers)) {
				if (typeof sent !== "string") warnings.push(`${at}: the header ${shown(header)} is not a string, so it is left out.`);
				else headers[header] = sent;
			}
		}
		// A FIELD THIS FILE CANNOT READ IS SAID AND DROPPED, never silently ignored (this file's own
		// rule; a reader found two of them doing it on 2026-12-25).
		if (value.body !== undefined && !isRecord(value.body)) {
			warnings.push(`${at}: "body" must be an object, so nothing extra is sent.`);
		}
		// WHO WRITES, HERE: a server of the person's own says whose sign-in it knows. Whoever stands on the way could
		// write in that name, so a server that brings somebody's words is https (or this computer), or has none.
		let owner = "";
		if (typeof value.owner === "string" && value.owner.trim() !== "") {
			const who = filled(value.owner.trim());
			if (who.kind === "value") owner = line(who.value, "", MOST.owner);
			else if (who.kind === "unread") warnings.push(`${at}: the file ${who.path} could not be read, so no words are asked for it.`);
			else if (!who.optional) warnings.push(`${at}: the variable ${who.name} isn't set, so no words are asked for it.`);
		}
		if (owner !== "" && !safe(url)) {
			warnings.push(`${at}: a server that brings somebody's words is asked over https (or on this computer), so no words are asked for it.`);
			owner = "";
		}
		servers.set(name, { url, headers, body: isRecord(value.body) ? (value.body as Record<string, unknown>) : {}, ...(owner === "" ? {} : { owner }) });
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

function oneWatch(entry: unknown, where: string, servers: Servers, warnings: string[], unset: string[], ofProject: boolean, from: string | undefined, mine: Texts): WatchConfig | undefined {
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
		warnings.push(`${where}: a "${shown(trigger.type)}" trigger can't be written here; only "event" can. For a time, ask for a schedule in the chat.`);
		return undefined;
	}
	const name = labelOf(entry);
	if (!trigger.event) {
		warnings.push(`${where} (${name}): an event trigger names its event.`);
		return undefined;
	}
	const server = servers.get(trigger.server);
	if (typeof server === "string") {
		unset.push(`${named(name, from)}: ${shown(server)} isn't set`);
		return undefined;
	}
	if (!server) {
		// Why it was refused has been said.
		if (!servers.has(trigger.server)) warnings.push(`${where} (${name}): no server is named "${shown(trigger.server)}" under "servers".`);
		return undefined;
	}
	const hold = number(entry.hold, DEFAULTS.hold);
	if (entry.owner !== undefined) {
		// Said on the server, where the address is: a folder's file must never be able to say who wrote a line, and a
		// person's own file has one place for it.
		warnings.push(`${where} (${name}): "owner" is said on the server, in your own file, so this one is not read.`);
	}
	const myTexts = mine.get(name) ?? {};
	const answer = myTexts.answer ?? line(entry.answer, "", MOST.answer);
	return {
		trigger,
		server,
		name,
		say: myTexts.say ?? line(entry.say, "Something happened in {name}.", MOST.say),
		...(server.owner === undefined ? {} : { owner: server.owner }),
		...(answer === "" ? {} : { answer, ...(myTexts.answer === undefined ? {} : { answerOwn: true }) }),
		...(from === undefined ? {} : { from }),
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
	const triggers = new Map<string, { entry: unknown; where: string; ofProject: boolean; from: string | undefined }>();
	const mine: Texts = new Map();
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
		// What the chat calls the file a trigger came from: as this folder names it (".pi/scheduled-work.json"), so
		// that whatever the file says is seen as that file's and not as the person's own words (src/listen.ts).
		const from = ofProject ? relative(project.cwd, path) : undefined;
		if (ofProject && parsed?.slice !== undefined) found.push(`"slice" counts only in ${own}, because one timer runs every chat's schedules.`);
		if (!ofProject) {
			const { wrong } = sliceOf(getAgentDir());
			if (wrong !== undefined) found.push(wrong);
		}
		readServers(parsed?.servers, ofProject, servers, found);
		const here = new Set<string>();
		for (const [at, entry] of (Array.isArray(parsed?.triggers) ? parsed.triggers : []).entries()) {
			const name = isRecord(entry) ? labelOf(entry) : "";
			const where = `${path}: triggers[${at}]`;
			// What a chat has of a source is kept under its name.
			if (name !== "" && here.has(name)) found.push(`two triggers are called "${name}", so the second is left out. Give it a "name".`);
			else triggers.set(name === "" ? where : name, { entry, where, ofProject, from });
			here.add(name);
			// The person's own words about it, which no folder's file may take away.
			if (!ofProject && name !== "" && isRecord(entry)) {
				const said = line(entry.say, "", MOST.say);
				const how = line(entry.answer, "", MOST.answer);
				if (said !== "" || how !== "") mine.set(name, { ...(said === "" ? {} : { say: said }), ...(how === "" ? {} : { answer: how }) });
			}
		}
		warnings.push(...found.map((one) => `${path}: ${one}`));
	}
	const watch = [...triggers.values()].flatMap(({ entry, where, ofProject, from }) => oneWatch(entry, where, servers, warnings, unset, ofProject, from, mine) ?? []);
	return { watch, warnings, unset };
}
