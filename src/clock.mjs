/**
 * clock.mjs — the schedules on disk, when each is due, and what opens a chat that is closed.
 *
 * PLAIN JAVASCRIPT ON PURPOSE: the systemd unit runs it with node itself (src/tick.mjs), and node
 * does not strip types from a file under node_modules. The extension imports the same file.
 *
 * THE STORE is <agent dir>/scheduled-work/, one set of files per schedule, and each file has one writer:
 *
 *   <id>.json    the schedule. Written once when it is made and only ever deleted, so whatever is still
 *                running cannot bring a cancelled schedule back.
 *   <id>.state   the clock's: when it is next due, how often it ran, what failed last.
 *   <id>.due     it is time and no chat has taken it yet. A chat takes it by renaming it to
 *                <id>.taken.<pid>, which only one process can do, and deletes it once it is said.
 *   live/<session>.<pid>   a pi has this chat open.
 */
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Cron } from "croner";

/** @typedef {{type: "at", at: string}} At */
/** @typedef {{type: "every", every: string}} Every */
/** @typedef {{type: "cron", cron: string, zone: string}} CronTrigger */
/** @typedef {{type: "event", event: string, args: {repo: string, number: number}}} EventTrigger */
/** @typedef {At | Every | CronTrigger | EventTrigger} Trigger */
/** @typedef {{id: string, sessionId: string, sessionFile: string, cwd: string, name: string, prompt: string, trigger: Trigger, createdAt: number}} Job */
/** @typedef {{next: number | null, runs: number, lastAt?: number, error?: string, failingSince?: number, looks?: number, opens?: number, openedAt?: number}} State */
/** @typedef {{dueAt: number, what?: string, last?: boolean}} Due */

const MINUTE = 60_000;
/** An event nobody could look at for this long is said, instead of being waited for in silence. */
const GIVE_UP_MS = 6 * 60 * MINUTE;
const LOOK_MS = 20_000;
const OPEN_TRIES = 3;
/** How long an opened chat gets before it is opened again. */
const OPEN_AGAIN_MS = 3 * MINUTE;

/** @param {string} agentDir */
export const storeOf = (agentDir) => join(agentDir, "scheduled-work");

/** @param {string} path @returns {any} */
function read(path) {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return undefined;
	}
}

/** The whole file or the old one, never a part. @param {string} path @param {unknown} value */
function write(path, value) {
	const beside = `${path}.${process.pid}.new`;
	writeFileSync(beside, JSON.stringify(value, null, 1), { mode: 0o600 });
	renameSync(beside, path);
}

/** @param {string} path */
const names = (path) => {
	try {
		return readdirSync(path);
	} catch {
		return [];
	}
};

// ---- when ------------------------------------------------------------------------------------

/** @param {string} every */
export function everyMs(every) {
	const [, count, unit] = /^(\d{1,5})(m|h|d)$/.exec(every.trim()) ?? [];
	const ms = Number(count) * ({ m: MINUTE, h: 60 * MINUTE, d: 24 * 60 * MINUTE }[unit ?? ""] ?? 0);
	return ms > 0 ? ms : undefined;
}

/** The first time after `after`, or null when there is none. @param {Trigger} trigger @param {number} createdAt @param {number} after @returns {number | null} */
export function nextTime(trigger, createdAt, after) {
	if (trigger.type === "at") return Date.parse(trigger.at) > after ? Date.parse(trigger.at) : null;
	if (trigger.type === "every") {
		const step = everyMs(trigger.every);
		return step === undefined ? null : createdAt + (Math.floor(Math.max(0, after - createdAt) / step) + 1) * step;
	}
	if (trigger.type === "cron") return new Cron(trigger.cron, { timezone: trigger.zone, paused: true }).nextRun(new Date(after))?.getTime() ?? null;
	return null;
}

/** How many times passed after `from` and up to `to`. Counted up to 1000. @param {Job} job @param {number} from @param {number} to */
export function missedBetween(job, from, to) {
	let count = 0;
	for (let at = nextTime(job.trigger, job.createdAt, from); at !== null && at <= to && count < 1000; at = nextTime(job.trigger, job.createdAt, at)) count += 1;
	return count;
}

/** What is wrong with a trigger, in words, or undefined. @param {Trigger} trigger @param {number} now */
export function wrongWith(trigger, now) {
	if (trigger.type === "at") {
		if (!/T\d{2}:\d{2}.*(Z|[+-]\d{2}:?\d{2})$/i.test(trigger.at) || Number.isNaN(Date.parse(trigger.at))) return "\"at\" is a time with its zone, like 2027-01-05T08:00:00+01:00.";
		if (Date.parse(trigger.at) <= now) return `${trigger.at} has passed. It is ${new Date(now).toISOString()} now.`;
	} else if (trigger.type === "every") {
		if (everyMs(trigger.every) === undefined) return "\"every\" is a number and m, h or d: 15m, 13h, 1d.";
	} else if (trigger.type === "cron") {
		if (trigger.cron.trim().split(/\s+/).length !== 5) return "\"cron\" has five fields: minute, hour, day of the month, month, day of the week.";
		try {
			if (nextTime(trigger, now, now) === null) return "This cron line never comes.";
		} catch (error) {
			return `This cron line can't be read: ${said(error)}`;
		}
	} else {
		if (EVENTS[trigger.event] === undefined) return `The events are ${Object.keys(EVENTS).join(", ")}.`;
		if (!/^[\w.-]+\/[\w.-]+$/.test(trigger.args.repo) || !Number.isSafeInteger(trigger.args.number) || trigger.args.number <= 0) return "An event needs \"repo\" as owner/name and \"number\".";
	}
	return undefined;
}

/** @param {unknown} error */
export const said = (error) => (error instanceof Error ? error.message : String(error)).trim().split("\n").slice(-1)[0]?.slice(0, 300) ?? "";

// ---- events ----------------------------------------------------------------------------------

/** @param {string} command @param {string[]} args @param {number} [timeout] @returns {Promise<string>} */
const run = (command, args, timeout = LOOK_MS) =>
	new Promise((done, fail) => {
		execFile(command, args, { timeout, encoding: "utf8", env: { ...process.env, GH_PROMPT_DISABLED: "1" } }, (error, out, err) => {
			if (error === null) done(out);
			else fail(new Error(error.killed ? `${command} gave no answer in ${timeout / 1000} s` : err.trim() || error.message));
		});
	});

/** @param {string[]} args @returns {Promise<any>} */
const gh = async (args) => JSON.parse(await run("gh", args));

/**
 * What can be waited for. Each answers undefined while it hasn't happened, else what did. NOTHING
 * THAT SOMEBODY ELSE WROTE IS PASSED ON (a title, a branch, a check's name): it starts an agent.
 * @type {Record<string, (args: {repo: string, number: number}) => Promise<string | undefined>>}
 */
export const EVENTS = {
	"github.pull_request.closed": async ({ repo, number }) => {
		const { state } = await gh(["pr", "view", String(number), "-R", repo, "--json", "state"]);
		const link = `https://github.com/${repo}/pull/${number}`;
		return state === "OPEN" ? undefined : state === "MERGED" ? `${link} is merged.` : `${link} was closed without merging.`;
	},
	"github.checks.completed": async ({ repo, number }) => {
		const { statusCheckRollup: checks, state } = await gh(["pr", "view", String(number), "-R", repo, "--json", "state,statusCheckRollup"]);
		const link = `https://github.com/${repo}/pull/${number}`;
		/** A check run has status and conclusion, a commit status has only a state. @param {any} c */
		const end = (c) => (c.status === undefined || c.status === null ? (["PENDING", "EXPECTED"].includes(c.state) ? "" : c.state) : c.status === "COMPLETED" ? c.conclusion : "");
		const ends = (checks ?? []).map(end);
		if (ends.length === 0) return state === "OPEN" ? undefined : `${link} is closed and has no checks.`;
		if (ends.includes("")) return undefined;
		const bad = ends.filter((/** @type {string} */ e) => !["SUCCESS", "NEUTRAL", "SKIPPED"].includes(e)).length;
		return `The checks of ${link} are finished: ${bad === 0 ? `all ${ends.length} passed` : `${bad} of ${ends.length} failed`}.`;
	},
	"github.workflow_run.completed": async ({ repo, number }) => {
		const { status, conclusion } = await gh(["run", "view", String(number), "-R", repo, "--json", "status,conclusion"]);
		return status === "completed" ? `https://github.com/${repo}/actions/runs/${number} is finished: ${/^[a-z_]+$/.test(conclusion) ? conclusion : "no result"}.` : undefined;
	},
};

// ---- the store -------------------------------------------------------------------------------

/** @param {string} store @param {Omit<Job, "id" | "createdAt">} job @param {number} now @returns {Job} */
export function addJob(store, job, now) {
	mkdirSync(store, { recursive: true, mode: 0o700 });
	const made = { id: randomBytes(4).toString("hex"), ...job, createdAt: now };
	write(join(store, `${made.id}.json`), made);
	return made;
}

/** @param {string} store @returns {Job[]} */
export function jobsIn(store) {
	return names(store)
		.filter((name) => /^[0-9a-f]{8}\.json$/.test(name))
		.map((name) => read(join(store, name)))
		.filter((job) => job?.trigger !== undefined)
		.sort((a, b) => a.createdAt - b.createdAt);
}

/** @param {string} store @param {Job} job @returns {State} */
export const stateOf = (store, job) => read(join(store, `${job.id}.state`)) ?? { next: nextTime(job.trigger, job.createdAt, job.createdAt), runs: 0 };

/** @param {string} store @param {string} id */
export const isDue = (store, id) => names(store).some((name) => name === `${id}.due` || name.startsWith(`${id}.taken.`));

/** Whether there was one. The schedule goes first: what is left without it is swept up. @param {string} store @param {string} id */
export function removeJob(store, id) {
	const there = existsSync(join(store, `${id}.json`));
	rmSync(join(store, `${id}.json`), { force: true });
	for (const name of names(store)) if (name.startsWith(`${id}.`)) rmSync(join(store, name), { force: true });
	return there;
}

// ---- which pi has a chat open ----------------------------------------------------------------

/** When a process started, so that a number used again is another process. @param {number} pid */
function startOf(pid) {
	try {
		return readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)?.split(" ")[19] ?? "";
	} catch {
		return "";
	}
}

/** @param {number} pid */
function isAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return /** @type {any} */ (error).code === "EPERM";
	}
}

/** @param {string} store @param {string} sessionId @param {number} now */
export function markLive(store, sessionId, now) {
	mkdirSync(join(store, "live"), { recursive: true, mode: 0o700 });
	const path = join(store, "live", `${sessionId}.${process.pid}`);
	write(path, { at: now, start: startOf(process.pid) });
	return () => rmSync(path, { force: true });
}

/** The pi that opened this chat last, among those still running. @param {string} store @param {string} sessionId @returns {number | undefined} */
export function newestLive(store, sessionId) {
	/** @type {{pid: number, at: number} | undefined} */
	let newest;
	for (const name of names(join(store, "live"))) {
		const pid = Number(name.slice(sessionId.length + 1));
		if (!name.startsWith(`${sessionId}.`) || !Number.isSafeInteger(pid)) continue;
		const held = read(join(store, "live", name));
		if (held === undefined) continue;
		if (!isAlive(pid) || held.start !== startOf(pid)) rmSync(join(store, "live", name), { force: true });
		else if (newest === undefined || held.at > newest.at) newest = { pid, at: held.at };
	}
	return newest?.pid;
}

// ---- what a chat takes -----------------------------------------------------------------------

/**
 * Takes what is due for a chat, each only once. `done` is called when it is in the chat; until then a
 * pi that ends leaves it for the next one.
 * @param {string} store @param {string} sessionId @param {number} now
 * @returns {{job: Job, due: Due, missed: number, done: () => void}[]}
 */
export function takeDue(store, sessionId, now) {
	const taken = [];
	for (const job of jobsIn(store)) {
		if (job.sessionId !== sessionId) continue;
		const mine = join(store, `${job.id}.taken.${process.pid}`);
		try {
			renameSync(join(store, `${job.id}.due`), mine);
		} catch {
			continue;
		}
		const due = read(mine);
		if (due === undefined) {
			rmSync(mine, { force: true });
			continue;
		}
		const over = job.trigger.type === "at" || job.trigger.type === "event" || due.last === true;
		taken.push({ job, due, missed: missedBetween(job, due.dueAt, now), done: () => void (over ? removeJob(store, job.id) : rmSync(mine, { force: true })) });
	}
	return taken;
}

/** How long ago a file got its name. @param {string} path */
function age(path) {
	try {
		return Date.now() - statSync(path).ctimeMs;
	} catch {
		return 0;
	}
}

// ---- the tick --------------------------------------------------------------------------------

/** One tick at a time, whoever runs it. @param {string} store @param {() => Promise<void>} work */
async function alone(store, work) {
	const path = join(store, "tick.lock");
	try {
		if (Date.now() - statSync(path).mtimeMs > 5 * MINUTE || !isAlive(Number(readFileSync(path, "utf8")))) rmSync(path, { force: true });
	} catch {
		// No lock.
	}
	let file;
	try {
		file = openSync(path, "wx", 0o600);
	} catch {
		return;
	}
	try {
		writeFileSync(file, String(process.pid));
		await work();
	} finally {
		closeSync(file);
		rmSync(path, { force: true });
	}
}

/**
 * Marks what is due and opens the chats that are closed. It says nothing itself: a chat takes what is its own.
 * @param {string} store
 * @param {{now?: () => number, open?: (job: Job) => Promise<void>}} [how]
 */
export async function tick(store, { now = Date.now, open } = {}) {
	if (!existsSync(store)) return;
	await alone(store, async () => {
		const jobs = jobsIn(store);
		const known = new Set(jobs.map((job) => job.id));
		for (const name of names(store)) {
			const [, id, taken] = /^([0-9a-f]{8})\.(?:state|due|taken\.(\d+))$/.exec(name) ?? [];
			if (id === undefined) continue;
			if (!known.has(id)) rmSync(join(store, name), { force: true });
			// Taken by a pi that ended before it was said. Saying it takes no time, so an old one is that too: its number can
			// be another process's by now.
			else if (taken !== undefined && (!isAlive(Number(taken)) || age(join(store, name)) > MINUTE)) renameSync(join(store, name), join(store, `${id}.due`));
		}
		await Promise.all(jobs.map((job) => one(store, job, now, open)));
	});
}

/** @param {string} store @param {Job} job @param {() => number} now @param {((job: Job) => Promise<void>) | undefined} open */
async function one(store, job, now, open) {
	const state = stateOf(store, job);
	const waiting = isDue(store, job.id);
	/** @type {Due | undefined} */
	let due;
	if (job.trigger.type === "event") {
		if (!waiting) due = await look(job, state, now);
	} else if (state.next !== null && state.next <= now()) {
		// One that no chat has taken yet isn't written again: whoever takes it counts what passed since.
		if (!waiting) due = { dueAt: state.next };
		state.next = nextTime(job.trigger, job.createdAt, now());
	}
	if (due !== undefined) {
		// Before the state: a power cut between the two says it twice, the other way round never.
		write(join(store, `${job.id}.due`), due);
		state.runs += 1;
		state.lastAt = now();
		state.opens = 0;
		delete state.openedAt;
		if (due.last !== true) delete state.error;
	}
	const there = existsSync(join(store, `${job.id}.json`));
	if (open !== undefined && there && existsSync(join(store, `${job.id}.due`)) && newestLive(store, job.sessionId) === undefined) {
		if ((state.opens ?? 0) >= OPEN_TRIES) state.error = `the chat was opened ${OPEN_TRIES} times and didn't take it. It comes when you open the chat`;
		else if (state.openedAt === undefined || now() - state.openedAt >= OPEN_AGAIN_MS) {
			state.opens = (state.opens ?? 0) + 1;
			state.openedAt = now();
			try {
				await open(job);
			} catch (error) {
				state.error = `the chat couldn't be opened: ${said(error)}. It comes when you open the chat`;
			}
		}
	}
	write(join(store, `${job.id}.state`), state);
	// Cancelled or finished in the meantime.
	if (!existsSync(join(store, `${job.id}.json`))) removeJob(store, job.id);
}

/** @param {Job} job @param {State} state @param {() => number} now @returns {Promise<Due | undefined>} */
async function look(job, state, now) {
	if (job.trigger.type !== "event") return undefined;
	try {
		const what = await /** @type {any} */ (EVENTS[job.trigger.event])(job.trigger.args);
		delete state.error;
		delete state.failingSince;
		state.looks = 0;
		return what === undefined ? undefined : { dueAt: now(), what };
	} catch (error) {
		state.error = said(error);
		state.failingSince ??= now();
		state.looks = (state.looks ?? 0) + 1;
		if (now() - state.failingSince < GIVE_UP_MS || state.looks < 60) return undefined;
		return { dueAt: now(), last: true, what: `Nobody could look whether it happened, ${state.looks} times in a row. The last answer: ${state.error}. This wait is over.` };
	}
}

// ---- opening a closed chat -------------------------------------------------------------------

/**
 * The systemd slice everything started here runs in, from "slice" in <agent dir>/scheduled-work.json. None unless it is
 * set, and `wrong` when it can't be used: then none too.
 * @param {string} agentDir @returns {{slice?: string, wrong?: string}}
 */
export function sliceOf(agentDir) {
	const slice = read(join(agentDir, "scheduled-work.json"))?.slice;
	if (slice === undefined) return {};
	if (typeof slice === "string" && slice.length <= 100 && /^[A-Za-z0-9_]+(-[A-Za-z0-9_]+)*\.slice$/.test(slice)) return { slice };
	return { wrong: `"slice" must be the name of a systemd slice, like background.slice, so none is used.` };
}

/** @param {string} name */
export const onPath = (name) => (process.env.PATH ?? "").split(delimiter).map((dir) => join(dir, name)).find((path) => existsSync(path));
/** @param {string} text */
const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`;
/** @param {string} sessionId */
export const zmxName = (sessionId) => `pi-${sessionId}`;

/**
 * Opens a chat with nobody there, in a terminal of its own: under zmx, so that a person can look in
 * ("zmx attach pi-<session>"), or without it where there is none. It ends itself (schedules.ts). It runs in a
 * unit of its own, because what the timer's unit starts ends with that.
 * @param {string} agentDir @returns {(job: Job) => Promise<void>}
 */
export const opener = (agentDir) => async (job) => {
	if (!existsSync(job.sessionFile)) throw new Error("the chat's file is gone");
	if (!existsSync(job.cwd)) throw new Error(`the folder ${job.cwd} is gone`);
	if (onPath("pi") === undefined) throw new Error("pi isn't on the PATH");
	const zmx = onPath("zmx");
	const pi = `pi --session ${quoted(job.sessionFile)}`;
	// "script" runs its line with $SHELL, and this one is for sh. pi gets the person's own back.
	const shell = process.env.SHELL === undefined ? "" : `SHELL=${quoted(process.env.SHELL)}; export SHELL; `;
	const { slice } = sliceOf(agentDir);
	await run("systemd-run", [
		"--user", "--collect", "--quiet", ...(slice === undefined ? [] : [`--slice=${slice}`]), `--unit=${unitName(agentDir)}-chat-${job.sessionId}-${Date.now()}`, "--property=KillMode=process", "--property=StandardOutput=null", `--working-directory=${job.cwd}`,
		`--setenv=PATH=${process.env.PATH ?? ""}`, `--setenv=PI_CODING_AGENT_DIR=${agentDir}`, "--setenv=PI_SCHEDULED_WORK_OPENED=1", "--setenv=TERM=xterm-256color", "--setenv=SHELL=/bin/sh",
		"--", "script", "-qec", `stty rows 50 cols 160; ${shell}exec ${zmx === undefined ? pi : `${quoted(zmx)} attach ${zmxName(job.sessionId)} ${pi}`}`, "/dev/null",
	]);
};

// ---- the timer -------------------------------------------------------------------------------

/** @param {string} agentDir */
export function unitName(agentDir) {
	return agentDir === join(homedir(), ".pi", "agent") ? "pi-scheduled-work" : `pi-scheduled-work-${createHash("sha256").update(agentDir).digest("hex").slice(0, 8)}`;
}

const unitDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "systemd", "user");

/** The path that stays the same when the package is updated, where there is one. @param {string} agentDir */
function tickPath(agentDir) {
	const here = fileURLToPath(new URL("./tick.mjs", import.meta.url));
	const installed = join(agentDir, "npm", "node_modules", "@cad0p", "pi-scheduled-work", "src", "tick.mjs");
	try {
		return realpathSync(installed) === realpathSync(here) ? installed : here;
	} catch {
		return here;
	}
}

/**
 * The timer runs while there is a schedule, and not otherwise. "timer" when systemd has it, "none" when there is
 * nothing to run, "here" when this machine has no systemd: then an open pi ticks itself.
 * @param {string} agentDir @returns {Promise<"timer" | "none" | "here">}
 */
export async function setTimer(agentDir) {
	const unit = unitName(agentDir);
	const [service, timer] = [join(unitDir(), `${unit}.service`), join(unitDir(), `${unit}.timer`)];
	const wanted = () => jobsIn(storeOf(agentDir)).length > 0;
	if (!wanted()) {
		if (!existsSync(timer)) return "none";
		await run("systemctl", ["--user", "disable", "--now", `${unit}.timer`]).catch(() => undefined);
		rmSync(timer, { force: true });
		rmSync(service, { force: true });
		await run("systemctl", ["--user", "daemon-reload"]).catch(() => undefined);
		// Another chat made one in the meantime.
		return wanted() ? setTimer(agentDir) : "none";
	}
	try {
		if (onPath("systemd-run") === undefined || onPath("script") === undefined) return "here";
		await run("systemctl", ["--user", "show-environment"]);
	} catch {
		return "here";
	}
	/** systemd reads % and \ and " in a unit, and $ in a command. @param {string} text */
	const unitText = (text) => `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%")}"`;
	/** @param {string} text */
	const word = (text) => unitText(text).replaceAll("$", "$$$$");
	const { slice } = sliceOf(agentDir);
	const files = {
		[service]: `# Written by @cad0p/pi-scheduled-work. It goes when the last schedule does.\n[Unit]\nDescription=pi: what is scheduled in its chats\n\n[Service]\nType=oneshot\nTimeoutStartSec=120\n${slice === undefined ? "" : `Slice=${slice}\n`}Environment=${unitText(`PATH=${process.env.PATH ?? ""}`)}\nExecStart=${word(process.execPath)} ${word(tickPath(agentDir))} ${word(agentDir)}\n`,
		[timer]: `# Written by @cad0p/pi-scheduled-work. It goes when the last schedule does.\n[Unit]\nDescription=pi: what is scheduled in its chats, each minute\n\n[Timer]\nOnCalendar=minutely\nAccuracySec=5s\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n`,
	};
	let changed = false;
	mkdirSync(unitDir(), { recursive: true });
	for (const [path, text] of Object.entries(files)) {
		if (existsSync(path) && readFileSync(path, "utf8") === text) continue;
		writeFileSync(path, text);
		changed = true;
	}
	if (changed) await run("systemctl", ["--user", "daemon-reload"]);
	await run("systemctl", ["--user", "enable", "--now", `${unit}.timer`]);
	// The last schedule went in the meantime.
	return wanted() ? "timer" : setTimer(agentDir);
}
