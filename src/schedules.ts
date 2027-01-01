/**
 * schedules.ts — an agent starts at a time, on a timer, or when something happened: the tools it makes that
 * with, the line the chat gets, the list a person sees, and the end of a chat that was opened for it.
 *
 * The clock is not here (clock.mjs, run by systemd each minute): an open pi only takes what is due for its chat.
 */
import { execFile } from "node:child_process";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { snapshotBackgroundWork, sessionIdentityForms } from "@cad0p/pi-background-work";
import { Type } from "typebox";
import { addJob, isDue, jobsIn, type Job, markLive, newestLive, onPath, removeJob, said, setTimer, stateOf, storeOf, takeDue, tick, type Trigger, wrongWith } from "./clock.mjs";
import { EVENTS, ghHere, look, sentence } from "./github.mjs";

const DUE_TYPE = "scheduled-work:due";
const TAKE_MS = 2000;
const TICK_MS = 60_000;
/** A chat opened by the clock ends once it has been quiet for this long with nobody looking. */
const QUIET_MS = 10_000;
/** The same before its agent ran at all: a slow start isn't quiet. */
const NEVER_RAN_MS = 120_000;
/** And at work, but without a word or a tool call for this long. */
const STUCK_MS = 6 * 60 * 60_000;

const clock = (at: number, zone?: string) => new Date(at).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: zone, timeZoneName: "short" });

function spelled(ms: number): string {
	const minutes = Math.round(ms / 60_000);
	if (minutes < 60) return `${minutes} min`;
	const hours = Math.round(minutes / 60);
	return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} days`;
}

export function when(trigger: Trigger): string {
	if (trigger.type === "at") return "once";
	if (trigger.type === "every") return `every ${trigger.every}`;
	if (trigger.type === "cron") return `cron ${trigger.cron} (${trigger.zone})`;
	return `${trigger.name} ${trigger.arguments.repo} ${trigger.arguments.number}`;
}

function row(store: string, job: Job, here: string) {
	const state = stateOf(store, job);
	return {
		id: job.id,
		name: job.name,
		when: when(job.trigger),
		next: isDue(store, job.id) ? "due now, its chat hasn't taken it yet" : job.trigger.type === "event" ? "when it happens" : state.next === null ? "never" : clock(state.next),
		runs: state.runs,
		...(state.lastAt === undefined ? {} : { last: clock(state.lastAt) }),
		...(state.error === undefined ? {} : { problem: state.error }),
		chat: job.sessionId === here ? "this one" : job.sessionId,
		folder: job.cwd,
	};
}

const text = (what: unknown) => ({ content: [{ type: "text" as const, text: typeof what === "string" ? what : JSON.stringify(what, null, 1) }], details: undefined });

/** Whether somebody looks at this terminal; undefined when zmx can't say. */
const watched = () =>
	new Promise<boolean | undefined>((done) => {
		const mine = process.env.ZMX_SESSION;
		if (mine === undefined || onPath("zmx") === undefined) return done(false);
		execFile("zmx", ["list"], { timeout: 5000, encoding: "utf8" }, (error, out) => {
			const line = out?.split("\n").find((one) => one.includes(`name=${mine}\t`));
			done(error !== null || line === undefined ? undefined : !/\bclients=0\b/.test(line));
		});
	});

/**
 * What this process knows of itself, over a reload and for the helpers' sessions in it. `opened`: the clock opened it.
 * The mark is taken out of the environment, or a pi that this chat's agent starts would end itself too.
 */
const self = ((globalThis as { [key: symbol]: unknown })[Symbol.for("pi-scheduled-work")] ??= { opened: process.env.PI_SCHEDULED_WORK_OPENED === "1", started: false }) as { opened: boolean; started: boolean };
delete process.env.PI_SCHEDULED_WORK_OPENED;

/** zmx needs somebody attached to start a session. That one, which nobody looks at, goes with this. */
const letGo = () => void (process.env.ZMX_SESSION !== undefined && execFile("zmx", ["detach"], { timeout: 5000 }, () => undefined));

/** A chat the clock opened that never began, such as one where another extension asks something first, ends too. */
function endWhenStuck() {
	setTimeout(() => void (self.started || letGo()), NEVER_RAN_MS / 2).unref();
	setTimeout(async () => {
		if (self.started) return;
		if ((await watched()) === true) endWhenStuck();
		else process.exit(1);
	}, NEVER_RAN_MS).unref();
}

export function schedules(pi: ExtensionAPI) {
	if (self.opened && !self.started) endWhenStuck();
	const agentDir = getAgentDir();
	const store = storeOf(agentDir);
	let stop: (() => void) | undefined;
	let how: "timer" | "none" | "here" = "none";

	const footer = (ctx: ExtensionContext) => {
		if (!ctx.hasUI) return;
		const mine = jobsIn(store).filter((job) => job.sessionId === ctx.sessionManager.getSessionId());
		const next = mine.map((job) => stateOf(store, job).next).filter((at): at is number => at !== null).sort((a, b) => a - b)[0];
		ctx.ui.setStatus("scheduled-work", mine.length === 0 ? undefined : `⏰ ${mine.length} scheduled${next === undefined ? "" : `, next ${clock(next)}`}`);
	};

	const changed = async (ctx: ExtensionContext) => {
		how = await setTimer(agentDir);
		footer(ctx);
	};

	/** What is due for this chat goes into it: starts an idle agent, reaches a working one after its tool call. */
	const deliver = (ctx: ExtensionContext) => {
		const sessionId = ctx.sessionManager.getSessionId();
		// Two pis can have one chat open: the one opened last takes it.
		if (newestLive(store, sessionId) !== process.pid) return 0;
		const now = Date.now();
		const taken = takeDue(store, sessionId, now);
		for (const { job, due, missed, done } of taken) {
			const late = now - due.dueAt;
			const lines = [`Scheduled: ${job.name} (${job.id}, ${when(job.trigger)}).`];
			if (due.what !== undefined) lines.push(due.what);
			if (late > 3 * TICK_MS) lines.push(`It was due ${clock(due.dueAt)}, ${spelled(late)} ago${missed > 0 ? `, and ${missed === 1 ? "one more run" : `${missed} more runs`} passed since. This one run stands for all of them` : ""}.`);
			pi.sendMessage(
				{ customType: DUE_TYPE, content: `${lines.join(" ")}\n\n${job.prompt}`, display: true, details: { id: job.id, dueAt: new Date(due.dueAt).toISOString(), missed } },
				{ triggerTurn: true, deliverAs: "steer" },
			);
			done();
		}
		if (taken.length > 0) void changed(ctx).catch(() => undefined);
		return taken.length;
	};

	const tools = (ctx: ExtensionContext) => {
		pi.registerTool({
			name: "schedule",
			label: "Schedule",
			description:
				"Start this chat's agent at a time, on a timer, or when something happened on GitHub. It works when pi is closed: the chat is opened for it, and a run missed while the computer was off comes once, late. " +
				"Give a name, the prompt the agent gets then, and exactly one of at, every, cron or event. For a wait of minutes inside your current work use `timer`.",
			promptSnippet: "Start this chat's agent later: at a time, on a timer, or when something happened on GitHub",
			parameters: Type.Object({
				name: Type.String({ minLength: 1, maxLength: 80, description: "A few words a person knows it by" }),
				prompt: Type.String({ minLength: 1, maxLength: 8000, description: "What you are to do then. You have this chat's history" }),
				at: Type.Optional(Type.String({ description: "Once: a time with its zone, 2027-01-05T08:00:00+01:00" })),
				every: Type.Optional(Type.String({ description: "Again and again, counted from now: 15m, 13h, 1d. 1d is 24 hours; for a time of day use cron" })),
				cron: Type.Optional(Type.String({ description: "Five fields, in this computer's time zone: 0 8 * * 1-5" })),
				event: Type.Optional(
					Type.Object(
						{ name: Type.Union(Object.keys(EVENTS).map((name) => Type.Literal(name))), repo: Type.String({ description: "owner/name" }), number: Type.Integer({ minimum: 1, description: "The pull request's number, or the workflow run's id" }) },
						{ description: "Once, within about a minute of it. github.pull_request.closed says whether it was merged; github.checks.completed is a pull request's checks" },
					),
				),
			}),
			execute: async (_id, args, _signal, _update, ctx) => {
				const given = [args.at, args.every, args.cron, args.event].filter((one) => one !== undefined);
				if (given.length !== 1) throw new Error("Give exactly one of at, every, cron or event.");
				const trigger: Trigger =
					args.at !== undefined
						? { type: "at", at: args.at }
						: args.every !== undefined
							? { type: "every", every: args.every }
							: args.cron !== undefined
								? { type: "cron", cron: args.cron, zone: Intl.DateTimeFormat().resolvedOptions().timeZone }
								: { type: "event", name: String(args.event?.name), arguments: { repo: args.event?.repo ?? "", number: args.event?.number ?? 0 } };
				const wrong = wrongWith(trigger, Date.now());
				if (wrong !== undefined) throw new Error(wrong);
				const sessionFile = ctx.sessionManager.getSessionFile();
				if (sessionFile === undefined) throw new Error("This chat isn't saved (--no-session), so nothing could open it again.");
				if (trigger.type === "event") {
					// One look now: a wrong number or a missing sign-in is said here, and what has happened needs no wait.
					const seen = (await look([trigger], ghHere)).get(trigger);
					if (seen?.error !== undefined) throw new Error(`Nothing is scheduled: ${seen.error}.`);
					if (seen?.event !== undefined) return text(`Nothing to wait for, so nothing is scheduled. ${sentence(trigger, seen.event)}`);
				}
				const job = addJob(store, { sessionId: ctx.sessionManager.getSessionId(), sessionFile, cwd: ctx.cwd, name: args.name, prompt: args.prompt, trigger }, Date.now());
				try {
					await changed(ctx);
				} catch (error) {
					removeJob(store, job.id);
					throw new Error(`Nothing is scheduled: the timer couldn't be set (${said(error)}).`);
				}
				return text({ ...row(store, job, job.sessionId), ...(how === "here" ? { note: "This computer has no systemd, so it runs only while a pi is open." } : {}) });
			},
		});
		pi.registerTool({
			name: "list_schedules",
			label: "List schedules",
			description: "What is scheduled: when each comes next, how often it ran, and what went wrong. This chat's, or with all every chat's on this computer.",
			promptSnippet: "What is scheduled, and what went wrong",
			parameters: Type.Object({ all: Type.Optional(Type.Boolean()) }),
			execute: async (_id, { all }, _signal, _update, ctx) => {
				const here = ctx.sessionManager.getSessionId();
				const rows = jobsIn(store).filter((job) => all === true || job.sessionId === here).map((job) => row(store, job, here));
				return text(rows.length === 0 ? "Nothing is scheduled." : rows);
			},
		});
		pi.registerTool({
			name: "cancel_schedule",
			label: "Cancel a schedule",
			description: "Takes a schedule away by its id. It doesn't come again.",
			promptSnippet: "Take a schedule away by its id",
			parameters: Type.Object({ id: Type.String() }),
			execute: async (_id, { id }, _signal, _update, ctx) => {
				if (!/^[0-9a-f]{8}$/.test(id) || !removeJob(store, id)) throw new Error(`No schedule has the id ${id}.`);
				await changed(ctx);
				return text(`${id} is cancelled.`);
			},
		});
		footer(ctx);
	};

	/** The end of a chat the clock opened: nothing left to do, and nobody looking. */
	const endWhenQuiet = (ctx: ExtensionContext) => {
		const started = Date.now();
		let ran = false;
		let quietSince: number | undefined;
		let first = true;
		let unsure = 0;
		let lastSign = Date.now();
		const sign = () => void (lastSign = Date.now());
		const offs = [pi.on("agent_start", () => void (ran = true)), pi.on("message_update", sign), pi.on("message_end", sign), pi.on("tool_execution_start", sign), pi.on("tool_execution_update", sign), pi.on("tool_execution_end", sign)];
		const timer = setInterval(async () => {
			const sessionId = ctx.sessionManager.getSessionId();
			if (first) {
				first = false;
				return letGo();
			}
			let busy = !ctx.isIdle() || ctx.hasPendingMessages() || jobsIn(store).some((job) => job.sessionId === sessionId && isDue(store, job.id));
			try {
				busy ||= snapshotBackgroundWork(sessionIdentityForms(ctx.sessionManager)).items.length > 0;
			} catch {
				busy = true;
			}
			const seen = await watched();
			unsure = seen === undefined ? unsure + 1 : 0;
			// Somebody is there, or may be: zmx gets a minute to say so.
			if (seen === true || (seen === undefined && unsure < 30)) return void ((quietSince = undefined), sign());
			// At work without a sign for hours is a question that nobody is there to answer.
			if (busy && Date.now() - lastSign < STUCK_MS) return void (quietSince = undefined);
			if (busy) {
				ctx.abort();
				// shutdown() waits for the agent, and an open question can hold that up.
				setTimeout(() => process.exit(1), QUIET_MS);
				return ctx.shutdown();
			}
			quietSince ??= Date.now();
			if (Date.now() - quietSince >= QUIET_MS && (ran || Date.now() - started >= NEVER_RAN_MS)) ctx.shutdown();
		}, TAKE_MS);
		return () => {
			clearInterval(timer);
			for (const off of offs) off();
		};
	};

	return {
		start(ctx: ExtensionContext) {
			self.started = true;
			stop?.();
			tools(ctx);
			const sessionId = ctx.sessionManager.getSessionId();
			const unmark = markLive(store, sessionId, Date.now());
			// A run without a screen (pi -p) ends with its own prompt, and what it took would end with it.
			const take = ctx.hasUI ? setInterval(() => void deliver(ctx), TAKE_MS) : undefined;
			// An update of the package can have moved what the timer runs, so the unit is looked at once here too.
			void changed(ctx).catch((error: unknown) => ctx.ui.notify(`Schedules: the timer couldn't be set: ${said(error)}`, "warning"));
			const own = setInterval(() => {
				footer(ctx);
				if (how === "here") void tick(store).catch(() => undefined);
			}, TICK_MS);
			const quiet = self.opened ? endWhenQuiet(ctx) : undefined;
			stop = () => {
				clearInterval(take);
				clearInterval(own);
				quiet?.();
				unmark();
				stop = undefined;
			};
		},
		stop: () => stop?.(),
		command() {
			pi.registerCommand("scheduled", {
				description: "What is scheduled, in every chat on this computer, and cancel one",
				handler: async (_args, ctx) => {
					const here = ctx.sessionManager.getSessionId();
					const rows = jobsIn(store).map((job) => row(store, job, here));
					if (rows.length === 0) return ctx.ui.notify("Nothing is scheduled.", "info");
					const lines = rows.map((one) => `${one.name} · ${one.when} · next: ${one.next}${one.problem === undefined ? "" : ` · problem: ${one.problem}`} · ${one.chat === "this one" ? "this chat" : one.folder} · ${one.id}`);
					const picked = await ctx.ui.select("Scheduled (Enter: cancel one, Esc: close)", lines);
					const chosen = picked === undefined ? undefined : rows[lines.indexOf(picked)];
					if (chosen === undefined || !(await ctx.ui.confirm("Cancel it?", `${chosen.name}: it doesn't come again.`))) return;
					removeJob(store, chosen.id);
					await changed(ctx);
					ctx.ui.notify(`${chosen.name} is cancelled.`, "info");
				},
			});
		},
	};
}
