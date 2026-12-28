/**
 * pi-scheduled-work — start a pi agent because it is time, or because something happened.
 *
 * TWO HALVES. SCHEDULES (src/schedules.ts, src/clock.mjs): a time, a timer or an event on GitHub, made by the
 * agent with a tool, kept on disk and run by systemd, so they come when pi is closed too. And THE LISTENER,
 * which is configured and lives as long as the session: an open session keeps one
 * question held at a source that can say "there is news, now"; when the answer is yes the chat
 * is given one line, which starts an idle agent and reaches a working one after its current tool
 * call.
 *
 * WHAT THE PACKAGE KNOWS ABOUT THE WORLD IS NOTHING: no address, no token, no words of anyone's.
 * All of it is configuration (src/config.ts), so the same code listens to any door that will hold
 * a question, and the line it puts in the chat is a template the configuration writes.
 *
 * IT RUNS IN AN OPEN MAIN SESSION ONLY. A subagent never listens: pi-subagents records its own
 * children as a `subagents:role` entry (its session-role.ts, "#310"), which is the marker it asks
 * other extensions to read; a session that has one is a child, and a child that woke its parent
 * would be a second mouth for the same news.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readConfig } from "./config.js";
import type { WatchConfig } from "./config.js";
import { schedules } from "./schedules.js";
import { watch } from "./watch.js";

/** The customType of the line this extension puts in the chat, and of its one-off notices. */
const WAKE_TYPE = "scheduled-work:watch";
const NOTICE_TYPE = "scheduled-work:notice";
/** pi-subagents' session-role entry: the marker a consumer in another extension matches. */
const ROLE_ENTRY_TYPE = "subagents:role";

function isSubagent(ctx: ExtensionContext): boolean {
	const entries = ctx.sessionManager.getEntries() as ReadonlyArray<{
		type?: string;
		customType?: string;
		data?: { role?: string };
	}>;
	for (let at = entries.length - 1; at >= 0; at -= 1) {
		const entry = entries[at];
		// The LAST one wins: a fork copies the parent's entry into the child, and the child's own
		// follows it.
		if (entry?.type === "custom" && entry.customType === ROLE_ENTRY_TYPE) return entry.data?.role === "subagent";
	}
	return false;
}

export default function activate(pi: ExtensionAPI): void {
	let live: AbortController | undefined;
	let ctxNow: ExtensionContext | undefined;
	const scheduled = schedules(pi);
	scheduled.command();

	const notice = (what: string) => {
		pi.appendEntry(NOTICE_TYPE, { at: new Date().toISOString(), what });
		ctxNow?.ui.notify(what, "warning");
	};

	const wake = (line: string, details: Record<string, unknown>) => {
		// ONE LINE, IN THE CHAT, WHICH STARTS AN IDLE AGENT ("triggerTurn") AND REACHES A WORKING ONE
		// AFTER ITS CURRENT TOOL CALL ("steer"). It carries no words of anyone's and no authority:
		// what travels with it is the event shape's own bookkeeping (which event ids, and whether the
		// server said some were skipped), and the words are read by the tool that already knows how.
		pi.sendMessage(
			{ customType: WAKE_TYPE, content: line, display: true, details: { at: new Date().toISOString(), ...details } },
			{ triggerTurn: true, deliverAs: "steer" },
		);
	};

	const start = (config: WatchConfig, signal: AbortSignal) => {
		void watch(config, { wake, notice }, signal).catch((error: unknown) => {
			if (signal.aborted) return;
			notice(`${config.name}: the listener stopped: ${error instanceof Error ? error.message : String(error)}`);
		});
	};

	pi.on("session_start", (_event, ctx) => {
		ctxNow = ctx;
		if (isSubagent(ctx)) return;
		scheduled.start(ctx);
		if (live) return;
		const { watch: sources, warnings } = readConfig();
		for (const warning of warnings) notice(warning);
		if (sources.length === 0) return;
		const controller = new AbortController();
		live = controller;
		for (const config of sources) start(config, controller.signal);
	});

	pi.on("session_shutdown", () => {
		scheduled.stop();
		live?.abort();
		live = undefined;
		ctxNow = undefined;
	});
}
