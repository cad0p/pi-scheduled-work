/**
 * pi-scheduled-work — start a pi agent because it is time, or because something happened.
 *
 * TWO HALVES. SCHEDULES (src/schedules.ts, src/clock.mjs): a time, a timer or an event on GitHub, made by the
 * agent with a tool, kept on disk and run by systemd, so they come when pi is closed too. And THE LISTENER
 * (src/listen.ts, src/watch.ts), which lives as long as the session: the one chat where the person typed /listen keeps a
 * question held at a source that can say "there is news, now", and what comes starts an idle agent or reaches a
 * working one after its current tool call.
 *
 * WHAT THE PACKAGE KNOWS ABOUT THE WORLD IS NOTHING: no address, no token, no name. All of it is configuration
 * (src/config.ts), and so is whose words a source may bring.
 *
 * IT RUNS IN A MAIN SESSION ONLY. pi-subagents records its own children as a `subagents:role` entry (its
 * session-role.ts, "#310"), which is the marker it asks other extensions to read.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { listening } from "./listen.js";
import { schedules } from "./schedules.js";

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
	const scheduled = schedules(pi);
	const listens = listening(pi);
	scheduled.command();
	listens.command();

	pi.on("session_start", (_event, ctx) => {
		if (isSubagent(ctx)) return;
		// First: it marks this pi as the one that has the chat open.
		scheduled.start(ctx);
		listens.start(ctx);
	});

	pi.on("session_shutdown", () => {
		listens.stop();
		scheduled.stop();
	});
}
