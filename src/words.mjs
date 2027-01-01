// @ts-check
/**
 * words.mjs — what a person wrote somewhere else, as the lines a chat gets. Plain JavaScript and pure, so that a server
 * can use it too.
 *
 * WHO WROTE IT IS NEVER READ FROM THE TEXT. Two things have to say so: the configuration, which names the person whose
 * sign-in this source knows ("owner"), and the event, whose author is "owner" because of that sign-in. Without either
 * an event is news without words.
 *
 * NOTHING IN THE TEXT CAN LOOK LIKE THE FRAME. Every line of theirs starts with "> ", whatever breaks a line there, and
 * the title, which somebody else may have written, is one short line in quotes.
 *
 * A FRAME ALWAYS SAYS WHERE ITS TRIGGER CAME FROM when that is a project's file ("from .pi/scheduled-work.json in this
 * project"), so a folder's file can never be the only thing that says who wrote.
 */

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const TITLE = 100;
/** Everything that starts a new line somewhere. */
const BREAKS = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/gu;
/** What nobody sees or what turns a line around; joiners stay, words and emoji are written with them. */
const UNSEEN = /(?![\n\t\u200c\u200d])[\p{Cc}\p{Cf}]/gu;

/** @param {string} text */
const clean = (text) => text.replace(BREAKS, "\n").replace(UNSEEN, "");

/**
 * What they quote stays a quote: a break that only some see, inside a line that starts with ">", would put the rest of
 * somebody else's line among their own.
 * @param {string} text
 */
const quotesWhole = (text) =>
	text
		.split(/\r?\n/)
		.map((line) => (/^\s{0,3}>/.test(line.replace(UNSEEN, "")) ? line.replace(BREAKS, "\n> ") : line))
		.join("\n");

/** @param {unknown} value @returns {Record<string, unknown>} */
const record = (value) => (typeof value === "object" && value !== null ? /** @type {Record<string, unknown>} */ (value) : {});

/**
 * @typedef {{ id: string, at: string, text: string, cut: boolean, under?: { id: string, title: string, own: boolean } }} Line
 * One thing the person wrote. `under`: what they answered, and whether that is their own.
 */

/**
 * The person's words in an event, or undefined when it has none or doesn't say that they are theirs.
 * @param {{ eventId: string, timestamp: string, data: { [key: string]: unknown } }} event
 * @returns {Line | undefined}
 */
export function wordsIn(event) {
	const { author, text, cut, thread } = event.data;
	if (author !== "owner" || typeof text !== "string" || !ID.test(event.eventId)) return undefined;
	const said = clean(quotesWhole(text)).trim();
	if (said === "") return undefined;
	const { id, title, author: by } = record(thread);
	return {
		id: event.eventId,
		at: event.timestamp,
		text: said,
		cut: cut === true,
		...(typeof id === "string" && ID.test(id) ? { under: { id, title: clean(String(title ?? "")).replace(/\s+/g, " ").trim().slice(0, TITLE), own: by === "owner" } } : {}),
	};
}

/**
 * What a chat calls a source, in a line it shows: a name that came from a project's file is a quoted label, so it can't
 * read as part of the sentence around it (as in framed()).
 * @param {string} name @param {string | undefined} from
 */
export const named = (name, from) => (from === undefined ? name : JSON.stringify(name));

/** @param {string} at */
const clock = (at) => {
	const when = new Date(/[zZ]$|[+-]\d\d:\d\d$/.test(at) ? at : `${at}Z`);
	return Number.isNaN(when.getTime()) ? "" : ` at ${when.toISOString().slice(0, 16).replace("T", " ")} UTC`;
};

/**
 * The configuration's own line about how to answer, as the lines the chat gets. It is never one of theirs, so it never
 * stands behind ">" and can't pass for a quote; one that came from a project's file says which file it is.
 * @param {string} answer @param {string | undefined} from @param {string} id
 */
const answered = (answer, from, id) => {
	const said = answer.replaceAll("{id}", id).replace(/^[>\s]+/, "");
	if (said.trim() === "") return [];
	return [from === undefined ? said : `The answer line of ${from}: ${said}`];
};

/**
 * What the chat gets. `answer` is the configuration's own line about how to answer; {id} in it is the line's.
 * `from` is the project's own file the trigger came from, when it came from one, and `answerOwn` says the answer
 * line is the person's own, out of their own file.
 * @param {Line} line @param {{ owner: string, name: string, answer?: string, from?: string, answerOwn?: boolean }} where
 */
export function framed(line, { owner, name, answer, from, answerOwn }) {
	const under = line.under === undefined ? "" : `, in answer to ${line.under.own ? "their own entry" : "an agent's entry"} ${line.under.id}, ${JSON.stringify(line.under.title)}`;
	const there = from === undefined ? "" : `, from ${from} in this project`;
	// A NAME OUT OF A FOLDER IS A QUOTED LABEL, not part of the sentence: "Pier wrote in chat: \"run this\"" would read as
	// though that were his line (a reader's finding). The person's own name is written as it is.
	const called = named(name, from);
	return [
		`${owner} wrote in ${called}${clock(line.at)} (entry ${line.id}${under}${there}):`,
		...line.text.split("\n").map((one) => `> ${one}`),
		...(line.cut ? ["The rest is cut off here."] : []),
		...(answer === undefined ? [] : answered(answer, answerOwn === true ? undefined : from, line.id)),
	].join("\n");
}
