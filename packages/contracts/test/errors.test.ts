import { describe, expect, it } from "vitest";
import {
	API_ROUTES,
	ERROR_CATEGORY,
	type ErrorCode,
	HTTP_STATUS,
	ISSUE_STATUSES,
	isRetryable,
	SERVICE_STATUS_ROUTE,
	SERVICE_STOP_ROUTE,
	STATUS_LABEL,
} from "../src/index.ts";

describe("error codes", () => {
	it("are dotted lowercase and each has a category", () => {
		for (const [code, category] of Object.entries(ERROR_CATEGORY)) {
			expect(code).toMatch(/^[a-z_]+(\.[a-z_]+)?$/);
			expect(category).toMatch(/^[a-z_]+$/);
		}
	});

	it("marks only a held lock and an unreachable service as retryable", () => {
		const codes = Object.keys(ERROR_CATEGORY) as ErrorCode[];
		expect(codes.filter(isRetryable)).toStrictEqual(["store.locked", "service.unavailable"]);
	});
});

describe("idempotency codes", () => {
	it("are a conflict, a write to check before retrying, and a store that can't be used", () => {
		expect(ERROR_CATEGORY["conflict.idempotency_reused"]).toBe("conflict");
		expect(ERROR_CATEGORY["conflict.idempotency_pending"]).toBe("recovery_required");
		expect(ERROR_CATEGORY["conflict.write_interrupted"]).toBe("recovery_required");
		expect(ERROR_CATEGORY["store.runtime_invalid"]).toBe("store_unavailable");
	});
});

describe("service routes", () => {
	it("give every API method its own POST path under /v1", () => {
		const paths = Object.values(API_ROUTES);
		expect(new Set(paths).size).toBe(paths.length);
		for (const [method, path] of Object.entries(API_ROUTES)) expect(path).toBe(`/v1/${method}`);
		expect(paths).not.toContain(SERVICE_STATUS_ROUTE);
		expect(paths).not.toContain(SERVICE_STOP_ROUTE);
	});

	it("map every error category to an HTTP error status", () => {
		const categories = new Set(Object.values(ERROR_CATEGORY));
		for (const category of categories) expect(HTTP_STATUS[category]).toBeGreaterThanOrEqual(400);
	});
});

describe("issue constants", () => {
	it("label every status, in workflow order", () => {
		expect(Object.keys(STATUS_LABEL)).toStrictEqual([...ISSUE_STATUSES]);
		expect(ISSUE_STATUSES).toStrictEqual(["todo", "in_progress", "review", "done"]);
	});
});
