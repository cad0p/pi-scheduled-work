/**
 * listen.ts — the one chat that listens: /listen, what an event becomes there, and going on after a reload.
 *
 * ONE CHAT, AND A PERSON SAYS WHICH. What comes in starts an agent and can be the person's own word, so it doesn't go
 * into every pi that is open. /listen writes the chat's id into one file; the newest /listen wins, and the chat that
 * listened before says so and stops. The id stays the same over a reload, a rewind and a restart, and a copy of the chat
 * (a fork, a helper's session) has another one. A second file says how far the listening has come: a chat that takes over
 * goes on there, so what was written while the first one was closed isn't lost.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { newestLive, storeOf } from "./clock.mjs";
import { readConfig, type WatchConfig } from "./config.js";
import type { EventCursor, EventOccurrence } from "./events.js";
import { watch, type Brought, type Place } from "./watch.js";
import { framed, named, wordsIn } from "./words.mjs";

/**
 * What nobody sees and what turns a terminal around. A notice is shown as it is written, and the words in one can come
 * out of a file - a warning about a folder's JSON carries a piece of that file - so the control and bidi characters are
 * taken out once, here, for every notice (a reader's finding: an OSC 52 in a broken file reached the clipboard).
 */
const UNSEEN = /(?![\n\t\u200c\u200d])[\p{Cc}\p{Cf}]/gu;
const clean = (text: string): string => text.replace(UNSEEN, "");

/** News without words. */
export const NEWS_TYPE = "scheduled-work:news";
/**
 * What the owner of the pi wrote somewhere else. `details.words` holds their text alone, for an extension that has to
 * tell it from other people's (pi-napkin's distill does). Nothing else is ever sent with this type.
 */
export const WORDS_TYPE = "scheduled-work:words";
const NOTICE_TYPE = "scheduled-work:notice";
const STATUS = "scheduled-work:listen";

interface Listener {
	sessionId: string;
	at: number;
}

/** How far the listening has come, whichever chat did it: since when, and per source after what. */
interface Reached {
	since: number;
	from: Record<string, EventCursor>;
}

/** What the chat calls a source, in a line it shows: a folder's name is quoted, as the frame quotes it (src/words.mjs). */
const called = named;

/** Why there is nothing to listen to: what waits for a variable, else the warnings, else no file names anything. */
const nothing = (unset: string[], warnings: string[]) =>
	unset.length > 0 ? `Nothing to listen to: ${unset.join("; ")}.` : warnings.length > 0 ? "Nothing to listen to." : "Nothing to listen to: no scheduled-work.json names anything.";

export function listening(pi: ExtensionAPI) {
	const store = storeOf(getAgentDir());
	const path = join(store, "listen.json");
	const reachedPath = join(store, "listen-reached.json");
	let stop: (() => void) | undefined;

	const listener = (): Listener | undefined => {
		try {
			const { sessionId, at } = JSON.parse(readFileSync(path, "utf8")) as Partial<Listener>;
			return typeof sessionId === "string" && typeof at === "number" ? { sessionId, at } : undefined;
		} catch {
			return undefined;
		}
	};

	const put = (file: string, value: Listener | Reached) => {
		mkdirSync(store, { recursive: true, mode: 0o700 });
		writeFileSync(`${file}.${process.pid}`, JSON.stringify(value), { mode: 0o600 });
		renameSync(`${file}.${process.pid}`, file);
	};

	const reached = (since: number): Reached => {
		try {
			const kept = JSON.parse(readFileSync(reachedPath, "utf8")) as Partial<Reached>;
			if (typeof kept.since === "number" && typeof kept.from === "object" && kept.from !== null) return { since: kept.since, from: kept.from };
		} catch {
			// None yet, or none that can be read: from when this chat began.
		}
		return { since, from: {} };
	};

	const notice = (ctx: ExtensionContext, what: string) => {
		const said = clean(what);
		pi.appendEntry(NOTICE_TYPE, { at: new Date().toISOString(), what: said });
		ctx.ui.notify(said, "warning");
	};

	/** What this chat has of one source since it began to listen, and where it goes on. */
	const placeOf = (ctx: ExtensionContext, source: string, began: number): Place => {
		const { since, from } = reached(began);
		const brought = ctx.sessionManager
			.getEntries()
			.flatMap((entry) => (entry.type === "custom_message" && (entry.customType === NEWS_TYPE || entry.customType === WORDS_TYPE) && Date.parse(entry.timestamp) >= began ? [entry.details as Brought] : []))
			.filter((one) => one?.source === source && Array.isArray(one.events));
		return { chat: ctx.sessionManager.getSessionId(), from: brought.at(-1)?.from ?? from[source] ?? null, since, had: brought.flatMap((one) => one.events) };
	};

	const bring = (config: WatchConfig, events: EventOccurrence[], brought: Brought) => {
		const lines = config.owner === undefined ? [] : events.flatMap((event) => wordsIn(event) ?? []);
		const news = events.length - lines.length;
		const parts = lines.map((line) => framed(line, { ...config, owner: config.owner ?? "" }));
		// WHAT A PROJECT'S FILE SAYS IS SHOWN AS THAT FILE'S. A person's own file speaks in their chat; one that came with a
		// folder says where it is, so a sentence in it can't read as the person's own (src/config.ts, src/words.mjs).
		const own = config.say.replaceAll("{name}", config.name);
		if (news > 0) parts.push(config.from === undefined ? own : `From ${config.from} in this project: ${own}`);
		pi.sendMessage(
			{
				customType: lines.length > 0 ? WORDS_TYPE : NEWS_TYPE,
				content: parts.join("\n\n"),
				display: true,
				details: { ...brought, ...(lines.length > 0 ? { words: lines.map((line) => line.text) } : {}) },
			},
			// Starts an idle agent, and reaches a working one after its tool call.
			{ triggerTurn: true, deliverAs: "steer" },
		);
	};

	const begin = (ctx: ExtensionContext) => {
		stop?.();
		const sessionId = ctx.sessionManager.getSessionId();
		const now = listener();
		if (now?.sessionId !== sessionId || !ctx.hasUI) return;
		const { watch: sources, warnings, unset } = readConfig(ctx);
		for (const warning of warnings) notice(ctx, warning);
		// Somebody typed /listen here: that it has ended isn't kept from them.
		if (sources.length === 0) return notice(ctx, nothing(unset, warnings));
		const ended = new AbortController();
		// pi writes a new chat's file only after its first answer. Until then what stands in the chat is lost with pi, so
		// the place waits for the file.
		const unwritten: Reached["from"] = {};
		const write = () => {
			if (Object.keys(unwritten).length === 0 || listener()?.sessionId !== sessionId) return;
			if (!existsSync(ctx.sessionManager.getSessionFile() ?? "")) return;
			const kept = reached(now.at);
			put(reachedPath, { ...kept, from: { ...kept.from, ...unwritten } });
			for (const name of Object.keys(unwritten)) delete unwritten[name];
		};
		const away = new Set<string>();
		const status = () => {
			// A name out of a folder is a quoted label wherever it is shown, as in the frame (src/words.mjs).
			const names = sources.map(({ name, from }) => (away.has(name) ? `${called(name, from)} (no answer)` : called(name, from))).join(", ");
			ctx.ui.setStatus(STATUS, `listening: ${names}`);
		};
		const running = sources.map((config) =>
			watch(
				config,
				{
					// Two pis can have one chat open: the one opened last listens.
					mine: () => listener()?.sessionId === sessionId && newestLive(store, sessionId) === process.pid,
					busy: () => !ctx.isIdle(),
					bring: (events, brought) => bring(config, events, brought),
					notice: (what) => notice(ctx, what),
					reached: (from) => {
						unwritten[config.name] = from;
						write();
					},
					answers: (yes) => {
						if (yes ? away.delete(config.name) : !away.has(config.name) && away.add(config.name)) status();
					},
				},
				placeOf(ctx, config.name, now.at),
				ended.signal,
			),
		);
		for (const [at, one] of running.entries())
			void one.done.catch((error: unknown) => {
				if (!ended.signal.aborted) {
					const one = sources[at];
					notice(ctx, `${one === undefined ? "a source" : called(one.name, one.from)}: the listener stopped: ${error instanceof Error ? error.message : String(error)}`);
				}
			});
		const off = pi.on("message_end", ({ message }) => {
			if (message.role !== "custom" || (message.customType !== NEWS_TYPE && message.customType !== WORDS_TYPE)) return;
			const { source, events } = message.details as Brought;
			running[sources.findIndex(({ name }) => name === source)]?.stands(events);
		});
		const offs = [off, pi.on("turn_end", write), pi.on("agent_end", write)];
		// Told within seconds when another chat takes over.
		const look = setInterval(() => {
			const other = listener();
			if (other?.sessionId === sessionId) return;
			stop?.();
			if (other !== undefined) notice(ctx, "Another chat listens now, so this one stopped. /listen here takes it back.");
		}, 2000);
		look.unref?.();
		stop = () => {
			clearInterval(look);
			ended.abort();
			for (const one of offs) one();
			ctx.ui.setStatus(STATUS, undefined);
			stop = undefined;
		};
		status();
	};

	return {
		start: begin,
		stop: () => stop?.(),
		command() {
			pi.registerCommand("listen", {
				description: "This chat hears what happens elsewhere, as scheduled-work.json names it (/listen off stops)",
				handler: async (args, ctx) => {
					const here = listener()?.sessionId === ctx.sessionManager.getSessionId();
					if (args.trim() === "off") {
						if (here) rmSync(path, { force: true });
						stop?.();
						return ctx.ui.notify(here ? "This chat doesn't listen any more." : "This chat wasn't listening.", "info");
					}
					const { watch: sources, warnings, unset } = readConfig(ctx);
					if (sources.length === 0) return ctx.ui.notify(clean([nothing(unset, warnings), ...warnings].join("\n")), "warning");
					if (ctx.sessionManager.getSessionFile() === undefined) return ctx.ui.notify("This chat isn't saved (--no-session), so it can't listen.", "warning");
					if (!here) {
						const before = listener();
						const at = Date.now();
						put(reachedPath, before === undefined ? { since: at, from: {} } : reached(before.at));
						put(path, { sessionId: ctx.sessionManager.getSessionId(), at });
					}
					begin(ctx);
					const where = sources.map(({ name, server, from }) => `${called(name, from)} (${new URL(server.url).host})`).join(", ");
					ctx.ui.notify(clean([`This chat listens to ${where}, also after a restart. Stop it with /listen off.`, ...unset.map((one) => `Not to ${one}.`)].join("\n")), "info");
				},
			});
		},
	};
}
