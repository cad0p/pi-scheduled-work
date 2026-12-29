/**
 * github.mjs — what can be waited for on GitHub: one look for all waits, the sentence an agent gets, the end of a
 * wait nobody could look at, and the bell that makes a look come sooner.
 *
 * SHARED: the clock of the CLI (clock.mjs, a systemd timer) and a server that is always up (Pi Roam) use this one file. It
 * keeps nothing, starts no agent and knows no chat. gh is handed in, because a server may have to run it on another machine.
 *
 * THE LOOK IS THE TRUTH, THE BELL IS NOT. GitHub's event stream says that something changed and not what, repeats itself, and
 * says nothing about the time it was cut. So a ring only means "look now", every wait is looked at each minute anyway, and an
 * account without event streams, a cut or an event that comes twice needs no code of its own.
 *
 * Names and fields are those of MCP Events (events.ts), so that a wait on an MCP server can stand beside these.
 */
import { spawn } from "node:child_process";

/** @typedef {{name: string, arguments: {repo: string, number: number}}} Wait */
/** @typedef {import("./events.js").EventOccurrence} Occurrence */
/** @typedef {{event?: Occurrence, error?: string}} Seen Neither: GitHub answered, and it hasn't happened. */
/** @typedef {{failingSince?: number, looks?: number, error?: string}} Tries */
/** @typedef {{code: number, out: string, err: string}} Ended */
/** Runs gh. `line` gets what it says while it runs, from both of its outputs. @typedef {(args: string[], how: {signal: AbortSignal, line?: (text: string) => void}) => Promise<Ended>} Gh */

const MINUTE = 60_000;
const LOOK_MS = 20_000;
/** How many waits one question holds. */
const AT_ONCE = 50;
/** A wait GitHub gave no answer about for this long is over. One that is only still open never is. */
const GIVE_UP_MS = 6 * 60 * MINUTE;
/** A gh that listens takes about 20 MB of its own and 30 MB that they share. Further waits are looked at each minute. */
const BELLS = 3;
/** gh connects again by itself. When it ends, it was refused: that one is left alone for this long. */
const BELL_AGAIN_MS = 10 * MINUTE;

const STATE = "com.github.pull_request.state.changed.v1";
const CHECKS = "com.github.pull_request.check_suite.status.changed.v1";

/** What can be waited for, and the events of GitHub's stream that can mean it. @type {Record<string, {rings: string[]}>} */
export const EVENTS = {
	"github.pull_request.closed": { rings: [STATE] },
	"github.checks.completed": { rings: [STATE, CHECKS] },
	"github.workflow_run.completed": { rings: [] },
};

/** What is wrong with a wait, in words, or undefined. @param {Wait} wait */
export function wrongWithWait({ name, arguments: { repo, number } }) {
	if (!Object.hasOwn(EVENTS, name)) return `The events are ${Object.keys(EVENTS).join(", ")}.`;
	if (!/^[A-Za-z0-9][\w.-]*\/[\w.-]+$/.test(repo) || !Number.isSafeInteger(number) || number <= 0) return "An event needs \"repo\" as owner/name and \"number\".";
	return undefined;
}

/** @param {Wait} wait */
export const linkOf = ({ name, arguments: { repo, number } }) => `https://github.com/${repo}/${name === "github.workflow_run.completed" ? "actions/runs" : "pull"}/${number}`;

// ---- the look --------------------------------------------------------------------------------

const FIELDS = `fragment f on UniformResourceLocatable {
	__typename
	... on PullRequest { state closedAt statusCheckRollup { contexts { checkRunCountsByState { state count } statusContextCountsByState { state count } } } }
	... on WorkflowRun { checkSuite { status conclusion updatedAt } }
}`;

/** @param {unknown} value */
const lower = (value) => (typeof value === "string" && /^[A-Z_]+$/.test(value) ? value.toLowerCase() : "unknown");

/** What GitHub's answer means for one wait. @param {Wait} wait @param {any} it @param {number} now @returns {Seen} */
function meaning(wait, it, now) {
	const isRun = wait.name === "github.workflow_run.completed";
	if (it?.__typename !== (isRun ? "WorkflowRun" : "PullRequest")) return { error: `GitHub shows no ${isRun ? "workflow run" : "pull request"} at ${linkOf(wait)} to the account gh is signed in with` };
	/** @param {string} at @param {Record<string, unknown>} data @returns {Seen} */
	const happened = (at, data) => ({ event: { eventId: `${wait.name}:${linkOf(wait)}:${at}`, name: wait.name, timestamp: at, data: { url: linkOf(wait), ...data } } });
	if (isRun) return it.checkSuite?.status === "COMPLETED" ? happened(it.checkSuite.updatedAt, { conclusion: lower(it.checkSuite.conclusion) }) : {};
	if (wait.name === "github.pull_request.closed") return it.state === "OPEN" ? {} : happened(it.closedAt, { state: lower(it.state) });
	const contexts = it.statusCheckRollup?.contexts;
	/** @param {string[]} states */
	const count = (states) => [...(contexts?.checkRunCountsByState ?? []), ...(contexts?.statusContextCountsByState ?? [])].reduce((sum, one) => sum + (states.includes(one.state) ? one.count : 0), 0);
	const passed = count(["SUCCESS", "NEUTRAL", "SKIPPED"]);
	const failed = count(["ACTION_REQUIRED", "CANCELLED", "ERROR", "FAILURE", "STALE", "STARTUP_FAILURE", "TIMED_OUT"]);
	// Whatever else GitHub counts isn't finished.
	const all = [...(contexts?.checkRunCountsByState ?? []), ...(contexts?.statusContextCountsByState ?? [])].reduce((sum, one) => sum + one.count, 0);
	if (all > passed + failed || (all === 0 && it.state === "OPEN")) return {};
	return happened(new Date(now).toISOString(), { passed, failed });
}

/** Why gh gave no answer, in one line. @param {Ended} ended */
function trouble({ code, err }) {
	if (code === 4) return "gh isn't signed in to GitHub";
	return err.trim().split("\n")[0]?.slice(0, 300) || `gh ended with ${code}`;
}

/**
 * Looks at all of them with one question to GitHub (50 in each). Never rejects: a wait without an answer has its error.
 * @template {Wait} W
 * @param {readonly W[]} waits @param {Gh} gh @param {number} [now] @returns {Promise<Map<W, Seen>>}
 */
export async function look(waits, gh, now = Date.now()) {
	/** @type {Map<W, Seen>} */
	const seen = new Map();
	for (let from = 0; from < waits.length; from += AT_ONCE) {
		const some = waits.slice(from, from + AT_ONCE);
		const links = [...new Set(some.map(linkOf))];
		const query = `{${links.map((link, i) => `u${i}: resource(url: ${JSON.stringify(link)}) { ...f }`).join("\n")}}\n${FIELDS}`;
		/** @type {any} */
		let data;
		/** @type {string | undefined} */
		let error;
		const signal = AbortSignal.timeout(LOOK_MS);
		try {
			const ended = await gh(["api", "graphql", "--hostname", "github.com", "-f", `query=${query}`], { signal });
			if (ended.code !== 0) error = trouble(ended);
			// gh also ends with an error when only a part was refused: the rest is in its answer.
			data = JSON.parse(ended.out).data;
		} catch (problem) {
			if (signal.aborted) error = `GitHub gave no answer in ${LOOK_MS / 1000} s`;
			else if (problem instanceof SyntaxError) error ??= "GitHub gave no answer that can be read";
			else error = problem instanceof Error ? problem.message.slice(0, 300) : String(problem);
		}
		for (const wait of some) {
			const it = data?.[`u${links.indexOf(linkOf(wait))}`];
			// null with an error beside it is no answer; null alone means that there is nothing, or nothing for this account.
			seen.set(wait, it === undefined || (it === null && error !== undefined) ? { error: error ?? "GitHub gave no answer" } : meaning(wait, it, now));
		}
	}
	return seen;
}

/**
 * Counts the looks without an answer in `tries`, which the caller keeps with the wait. True when the wait is over.
 * @param {Tries} tries @param {Seen} seen @param {number} now
 */
export function givenUp(tries, seen, now) {
	if (seen.error === undefined) {
		delete tries.error;
		delete tries.failingSince;
		delete tries.looks;
		return false;
	}
	tries.error = seen.error;
	tries.failingSince ??= now;
	tries.looks = (tries.looks ?? 0) + 1;
	// Counted too: a computer that slept for six hours didn't ask for six hours.
	return now - tries.failingSince >= GIVE_UP_MS && tries.looks >= 60;
}

// ---- what the agent is told ------------------------------------------------------------------

/**
 * The sentence for an event. NOTHING THAT SOMEBODY ELSE WROTE IS IN IT, no title, no branch, no check's name: it starts an agent.
 * @param {Wait} wait @param {Occurrence} event
 */
export function sentence(wait, { data }) {
	const link = linkOf(wait);
	if (wait.name === "github.pull_request.closed") return data.state === "merged" ? `${link} is merged.` : `${link} was closed without merging.`;
	if (wait.name === "github.workflow_run.completed") return `${link} is finished: ${data.conclusion}.`;
	const [passed, failed] = [Number(data.passed), Number(data.failed)];
	if (passed + failed === 0) return `${link} is closed and has no checks.`;
	return `The checks of ${link} are finished: ${failed === 0 ? `all ${passed} passed` : `${failed} of ${passed + failed} failed`}.`;
}

/** The same for a wait that is over without an answer. @param {Wait} wait */
export const gaveUp = (wait) => `GitHub gave no answer about ${linkOf(wait)} for 6 hours, so this wait is over. Nobody knows whether it happened.`;

// ---- a server that is always up --------------------------------------------------------------

/**
 * Looks at the waits each minute, and at once when GitHub rings. With no waits nothing runs, no timer and no gh.
 * Call `changed` when a wait is made or gone. `seen` is awaited, and no look runs beside it.
 * @template {Wait} W
 * @param {{gh: Gh, waits: () => readonly W[], seen: (looked: Map<W, Seen>) => Promise<void>, failed: (error: unknown) => void}} of
 */
export function watch({ gh, waits, seen, failed }) {
	/** @type {Map<string, {key: string, end: AbortController}>} */
	const bells = new Map();
	/** @type {Map<string, number>} */
	const quietUntil = new Map();
	/** @type {ReturnType<typeof setTimeout> | undefined} */
	let timer;
	let looking = false;
	let again = false;
	let over = false;

	/** @param {string} link @param {string[]} rings */
	const hang = (link, rings) => {
		const bell = { key: rings.join(), end: new AbortController() };
		bells.set(link, bell);
		// Any line of its own is a reason to look: an event, and "Listening" after each new connection, which missed what came before.
		/** @param {number} quiet */
		const ended = (quiet) => {
			if (bells.get(link) !== bell) return;
			bells.delete(link);
			quietUntil.set(link, Date.now() + quiet);
		};
		gh(["event", "listen", "--follow", "--resource", link, "--event", bell.key], { signal: bell.end.signal, line: (text) => void (/^(\{|Listening)/.test(text) && !bell.end.signal.aborted && ring()) }).then(
			() => ended(BELL_AGAIN_MS),
			// It couldn't run, or the machine it ran on went away: the next look tries again.
			() => ended(0),
		);
	};

	const hangAll = () => {
		/** @type {Map<string, Set<string>>} */
		const wanted = new Map();
		for (const wait of over ? [] : waits()) {
			const rings = EVENTS[wait.name]?.rings ?? [];
			const link = linkOf(wait);
			if (rings.length === 0 || (quietUntil.get(link) ?? 0) > Date.now()) continue;
			if (!wanted.has(link) && wanted.size >= BELLS) continue;
			wanted.set(link, new Set([...(wanted.get(link) ?? []), ...rings]));
		}
		for (const [link, bell] of [...bells]) {
			if ([...(wanted.get(link) ?? [])].sort().join() === bell.key) continue;
			bells.delete(link);
			bell.end.abort();
		}
		for (const [link, rings] of wanted) if (!bells.has(link)) hang(link, [...rings].sort());
		for (const [link, until] of quietUntil) if (until <= Date.now()) quietUntil.delete(link);
	};

	const ring = async () => {
		if (looking) return void (again = true);
		looking = true;
		clearTimeout(timer);
		timer = undefined;
		try {
			do {
				again = false;
				const now = over ? [] : waits();
				if (now.length > 0) await seen(await look(now, gh));
			} while (again && !over);
		} catch (error) {
			failed(error);
		} finally {
			looking = false;
			changed();
		}
	};

	const changed = () => {
		hangAll();
		if (over || waits().length === 0) {
			clearTimeout(timer);
			timer = undefined;
		} else if (!looking) timer ??= setTimeout(() => void ring(), MINUTE);
	};

	return {
		changed,
		ring: () => void ring(),
		close() {
			over = true;
			changed();
		},
	};
}

// ---- gh on this machine ----------------------------------------------------------------------

/** @type {Gh} */
export const ghHere = (args, { signal, line }) =>
	new Promise((done, fail) => {
		const child = spawn("gh", args, { signal, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GH_PROMPT_DISABLED: "1" } });
		const said = { out: "", err: "" };
		for (const [from, to] of /** @type {const} */ ([["stdout", "out"], ["stderr", "err"]])) {
			let rest = "";
			child[from].setEncoding("utf8").on("data", (piece) => {
				if (line === undefined) return void (said[to] += piece);
				const lines = (rest + piece).split("\n");
				rest = lines.pop() ?? "";
				lines.forEach(line);
			});
		}
		child.on("error", (error) => fail(/** @type {any} */ (error).code === "ENOENT" ? new Error("gh isn't installed") : error));
		child.on("close", (code) => done({ code: code ?? 1, ...said }));
	});
