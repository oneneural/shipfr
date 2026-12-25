import { API_ROUTES, API_VERSION, ERROR_CATEGORY, type ShipfrApi } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import { type Answered, answerFixtures } from "./api-requests.ts";
import { machine } from "./harness.ts";

// ADR 0035, the promise from the other side: a program written for API 1.0 keeps working. Every method's fixed 1.0
// requests (packages/service/test/fixtures/api/requests-1.0/) go through the service over the real core, and each must
// be answered as 1.0 answered it: a success stays a success, a refusal keeps its category, and a key 1.0 took is never
// refused as invalid_input. The schemas can't show a rule core joins keys by; these requests can.

/** What is wrong with one answer, or undefined when it is answered as 1.0 answered it. */
function differs(answered: Answered): string | undefined {
	const { file, index, method, outcome, recorded, version } = answered;
	const where = `${file} #${index} (${method})`;
	if (version !== API_VERSION) {
		return `${where}: answered with ShipFR-API-Version ${version ?? "missing"}`;
	}
	if (typeof outcome?.ok !== "boolean") return `${where}: no outcome`;
	if (recorded.ok) {
		return outcome.ok
			? undefined
			: `${where}: 1.0 answered it, now ${outcome.error.code}: ${outcome.error.message} ${JSON.stringify(outcome.error.details ?? {})}`;
	}
	if (outcome.ok) return `${where}: 1.0 refused it with ${recorded.code}, now it is answered`;
	const was = ERROR_CATEGORY[recorded.code];
	const now = ERROR_CATEGORY[outcome.error.code];
	return was === now
		? undefined
		: `${where}: 1.0 refused it with ${recorded.code} (${was}), now ${outcome.error.code} (${now}): ${outcome.error.message}`;
}

describe("API 1.0's requests (ADR 0035)", () => {
	it("are each answered as 1.0 answered them, through the service over the real core", async () => {
		const answered = await answerFixtures(machine());
		expect(answered.map(differs).filter((problem) => problem !== undefined)).toStrictEqual([]);
		// Every method was called by its own file, not only set up by another's.
		const called = new Set(
			answered
				.filter((one) => one.file === `${one.method}.json`)
				.map((one) => one.method as keyof ShipfrApi),
		);
		expect(
			Object.keys(API_ROUTES).filter((method) => !called.has(method as keyof ShipfrApi)),
		).toStrictEqual([]);
		// Most are answered: a refusal is recorded only where 1.0 refused a request a program would send as it is.
		const refused = answered.filter((one) => !one.recorded.ok).length;
		expect(refused).toBeLessThan(answered.length / 10);
	});
});
