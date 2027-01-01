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
 * A VARIABLE IS READ FROM THE ENVIRONMENT OF THE PI PROCESS, so whoever started pi decides it: npm, pnpm, yarn and bun put
 * the folder's package.json and .npmrc into that environment, which is why only the person's own file names one
 * (src/config.ts). A literal address or a file: place can be changed by no folder at all.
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
