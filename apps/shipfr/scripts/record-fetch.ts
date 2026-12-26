// Loaded into a released `shipfr mcp start` by upgrade.ts --record (`node --import`): each call it sends the service,
// and the answer it gets, goes to SHIPFR_RECORD_FILE as one JSON line, in the order the answers came. A release up to
// 0.13.0-beta.4 calls the service through the global `fetch`, a later one through node:http (src/local-client.ts).
import { appendFileSync } from "node:fs";
import http, { type ClientRequest, type IncomingMessage } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import process from "node:process";

const file = process.env.SHIPFR_RECORD_FILE;

function write(path: string, api: string | null, body: unknown, answer: string): void {
	if (path.startsWith("/v1/service/") || typeof body !== "string") return;
	const line = { path, api, body: JSON.parse(body), answer: JSON.parse(answer) };
	appendFileSync(file ?? "", `${JSON.stringify(line)}\n`);
}

if (file !== undefined) {
	const realFetch = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		const answer = await realFetch(input, init);
		const api = new Headers(init?.headers).get("ShipFR-API-Version");
		write(new URL(String(input)).pathname, api, init?.body, await answer.clone().text());
		return answer;
	};

	const realRequest = http.request;
	http.request = ((...args: Parameters<typeof http.request>): ClientRequest => {
		const sent = realRequest(...args);
		let body: unknown;
		const end = sent.end;
		sent.end = ((...given: unknown[]) => {
			body = given[0];
			return Reflect.apply(end, sent, given);
		}) as typeof sent.end;
		sent.on("response", (answer: IncomingMessage) => {
			// Read as it is told to the caller: a listener of its own would start the answer before the caller reads it.
			const chunks: Buffer[] = [];
			const emit = answer.emit;
			answer.emit = ((name: string, ...told: unknown[]) => {
				if (name === "data") chunks.push(told[0] as Buffer);
				if (name === "end") {
					const api = sent.getHeader("ShipFR-API-Version");
					write(
						sent.path,
						api === undefined ? null : String(api),
						body,
						String(Buffer.concat(chunks)),
					);
				}
				return Reflect.apply(emit, answer, [name, ...told]);
			}) as typeof answer.emit;
		});
		return sent;
	}) as typeof http.request;
	// The bundle's `import { request } from "node:http"` sees it too.
	syncBuiltinESMExports();
}
