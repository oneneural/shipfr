import { describe, expect, it } from "vitest";
import {
	ERROR_CATEGORY,
	type ErrorCode,
	ISSUE_STATUSES,
	isRetryable,
	STATUS_LABEL,
} from "../src/index.ts";

describe("error codes", () => {
	it("are dotted lowercase and each has a category", () => {
		for (const [code, category] of Object.entries(ERROR_CATEGORY)) {
			expect(code).toMatch(/^[a-z_]+(\.[a-z_]+)?$/);
			expect(category).toMatch(/^[a-z_]+$/);
		}
	});

	it("marks only a held lock as retryable", () => {
		const codes = Object.keys(ERROR_CATEGORY) as ErrorCode[];
		expect(codes.filter(isRetryable)).toStrictEqual(["store.locked"]);
	});
});

describe("issue constants", () => {
	it("label every status, in workflow order", () => {
		expect(Object.keys(STATUS_LABEL)).toStrictEqual([...ISSUE_STATUSES]);
		expect(ISSUE_STATUSES).toStrictEqual(["todo", "in_progress", "review", "done"]);
	});
});
