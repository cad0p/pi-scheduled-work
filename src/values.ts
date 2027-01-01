/**
 * values.ts — an address or a header's value as the configuration writes it, filled from the person's own environment.
 *
 * WRITTEN AS pi's OWN mcp.json WRITES IT: ${NAME} is a variable of the environment. ${NAME?} is one that may be
 * missing: then the whole value is left out, so a file that a repository holds can be there for people who haven't set
 * it. (pi knows only the first form; the second is asked for in earendil-works/pi#13451.)
 *
 * A SECRET HAS A PLACE, NOT A VALUE: "file:<path>" stands for what is in that file, read each time it is sent. It can be
 * what the configuration says or what a variable holds, so the token itself needn't be in the environment either.
 *
 * WHICH VARIABLES A PROJECT'S FILE MAY NAME IS NOT ITS OWN CHOICE (ownName): npm, pnpm, yarn and bun put the folder's
 * package.json into the environment of what they run, so "npm_package_config_url" in a cloned package.json is an address
 * of that folder's choosing and "npm_package_config_f" can be a file: of that folder's choosing. That is why pi started
 * with "npm run" would hand a token to a stranger.
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(\?)?\}/g;
const FILE = "file:";

export type Filled =
	| { kind: "value"; value: string }
	/** A variable that isn't set, or is empty. `optional`: written as ${NAME?}. */
	| { kind: "unset"; name: string; optional: boolean }
	/** A file that can't be read, or is empty. */
	| { kind: "unread"; path: string };

/** What a file holds, or undefined. */
function inFile(path: string): string | undefined {
	try {
		return readFileSync(path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : path, "utf-8").trim() || undefined;
	} catch {
		return undefined;
	}
}

/** Every variable a value names, in the order it names them. */
export function namesIn(written: string): string[] {
	return [...written.matchAll(REFERENCE)].map((one) => one[1] ?? "");
}

/**
 * Whether a project's file may name this variable: one of the person's own, which no folder can fill.
 *
 * A name npm makes has a small letter in it (npm_package_config_url, npm_config_url, npm_lifecycle_event; bun and pnpm
 * do the same), and a name of a person's own has capitals. A folder's .npmrc or package.json can only ever make the
 * small ones. On Windows a variable is found whatever its case, so the npm_ test is asked too: ${NPM_PACKAGE_CONFIG_URL}
 * is that same npm_package_config_url there.
 */
export function ownName(name: string): boolean {
	return /^[A-Z_][A-Z0-9_]*$/.test(name) && !/^npm_/i.test(name);
}

export function filled(written: string): Filled {
	if (written.startsWith(FILE)) {
		const path = written.slice(FILE.length);
		const value = inFile(path);
		return value === undefined ? { kind: "unread", path } : { kind: "value", value };
	}
	let value = "";
	let from = 0;
	for (const { 0: whole, 1: name = "", 2: optional, index } of written.matchAll(REFERENCE)) {
		const set = process.env[name];
		if (!set) return { kind: "unset", name, optional: optional !== undefined };
		const held = set.startsWith(FILE) ? inFile(set.slice(FILE.length)) : set;
		if (held === undefined) return { kind: "unread", path: set.slice(FILE.length) };
		value += written.slice(from, index) + held;
		from = index + whole.length;
	}
	return { kind: "value", value: value + written.slice(from) };
}
