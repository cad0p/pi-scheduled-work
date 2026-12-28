// What the systemd timer runs each minute: node tick.mjs <agent dir>.
import { opener, storeOf, tick } from "./clock.mjs";

const agentDir = process.argv[2];
if (agentDir === undefined) {
	console.error("usage: tick.mjs <agent dir>");
	process.exit(64);
}
await tick(storeOf(agentDir), { open: opener(agentDir) });
