// Loaded into a released `shipfr mcp start` by upgrade.ts --record (`node --import`): each call it sends the service,
// and the answer it gets, goes to SHIPFR_RECORD_FILE as one JSON line, in the order the answers came.
import { appendFileSync } from "node:fs";
import process from "node:process";

const file = process.env.SHIPFR_RECORD_FILE;
const real = globalThis.fetch;
if (file !== undefined) {
	globalThis.fetch = async (input, init) => {
		const answer = await real(input, init);
		const { pathname } = new URL(String(input));
		if (!pathname.startsWith("/v1/service/") && typeof init?.body === "string") {
			const api = new Headers(init.headers).get("ShipFR-API-Version");
			const line = {
				path: pathname,
				api,
				body: JSON.parse(init.body),
				answer: await answer.clone().json(),
			};
			appendFileSync(file, `${JSON.stringify(line)}\n`);
		}
		return answer;
	};
}
