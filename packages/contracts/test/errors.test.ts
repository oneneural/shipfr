import { describe, expect, it } from "vitest";
import {
	API_ROUTES,
	categoryOf,
	ERROR_CATEGORY,
	type ErrorCode,
	HTTP_STATUS,
	isOwnerUnchecked,
	isRetryable,
	OWNER_UNCHECKED,
	SERVICE_STATUS_ROUTE,
	SERVICE_STOP_ROUTE,
	SIMPLE_WORKFLOW,
	SOFTWARE_WORKFLOW,
	stateLabel,
	WORKFLOW_CATEGORIES,
	WORKFLOW_GATES,
} from "../src/index.ts";

describe("error codes", () => {
	it("are dotted lowercase and each has a category", () => {
		for (const [code, category] of Object.entries(ERROR_CATEGORY)) {
			expect(code).toMatch(/^[a-z_]+(\.[a-z_]+)?$/);
			expect(category).toMatch(/^[a-z_]+$/);
		}
	});

	it("marks only a held lock, a Git at work, an unreachable service and an export whose files changed as retryable", () => {
		const codes = Object.keys(ERROR_CATEGORY) as ErrorCode[];
		expect(codes.filter((code) => isRetryable({ code }))).toStrictEqual([
			"export.changed",
			"store.locked",
			"store.git_busy",
			"service.unavailable",
		]);
	});

	it("marks a refusal as retryable only when the service couldn't check who called", () => {
		const refused = (reason: string) => ({ code: "service.refused", details: { reason } }) as const;
		expect(isRetryable(refused(OWNER_UNCHECKED))).toBe(true);
		for (const reason of ["owner", "token", "host", "origin", "peer", "local_only"]) {
			expect(isRetryable(refused(reason))).toBe(false);
		}
		expect(isOwnerUnchecked({ code: "io.failure", details: { reason: OWNER_UNCHECKED } })).toBe(
			false,
		);
	});
});

describe("a code from a newer ShipFR", () => {
	const unknown = (category?: string) =>
		({
			code: "later.code",
			message: "M",
			...(category === undefined ? {} : { category }),
		}) as never;

	it("has the category sent with it, or internal, and never one inherited or made up", () => {
		expect(categoryOf(unknown("conflict"))).toBe("conflict");
		for (const category of [undefined, "later_category", "constructor"]) {
			expect(categoryOf(unknown(category))).toBe("internal");
		}
		expect(categoryOf({ code: "constructor", message: "M" } as never)).toBe("internal");
	});

	it("never changes the category of a code this ShipFR knows", () => {
		expect(categoryOf({ code: "store.locked", message: "M", category: "conflict" })).toBe(
			ERROR_CATEGORY["store.locked"],
		);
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

describe("workflow presets", () => {
	it("simple is v1's four states plus Canceled, any to any, no gates (ADR 0012)", () => {
		expect(
			SIMPLE_WORKFLOW.states.map(({ slug, label, category, order, next, requires }) => [
				slug,
				label,
				category,
				order,
				next,
				requires,
			]),
		).toStrictEqual([
			["todo", "To Do", "unstarted", 1, "any", []],
			["in_progress", "In Progress", "started", 2, "any", []],
			["review", "Review", "review", 3, "any", []],
			["done", "Done", "done", 4, "any", []],
			["canceled", "Canceled", "canceled", 5, "any", []],
		]);
		expect(SIMPLE_WORKFLOW.definition_of_done).toStrictEqual([]);
	});

	it("software is the brief's eight states with the 4-A gates (ADR 0012)", () => {
		expect(
			SOFTWARE_WORKFLOW.states.map(({ slug, category, next, requires }) => [
				slug,
				category,
				next,
				requires,
			]),
		).toStrictEqual([
			["triage", "backlog", ["specification", "ready", "canceled"], []],
			["specification", "backlog", ["ready", "triage", "canceled"], []],
			["ready", "unstarted", ["in_progress", "specification", "canceled"], []],
			["in_progress", "started", ["review", "ready", "canceled"], ["claim", "prerequisites"]],
			[
				"review",
				"review",
				["validation", "in_progress", "canceled"],
				["acceptance_criteria", "definition_of_done"],
			],
			["validation", "review", ["done", "in_progress", "canceled"], []],
			["done", "done", ["ready"], []],
			["canceled", "canceled", ["triage"], []],
		]);
		expect(SOFTWARE_WORKFLOW.definition_of_done).toStrictEqual([]);
	});

	it("uses only the six categories and four gates, and labels by slug", () => {
		for (const state of [...SIMPLE_WORKFLOW.states, ...SOFTWARE_WORKFLOW.states]) {
			expect(WORKFLOW_CATEGORIES).toContain(state.category);
			for (const gate of state.requires) expect(WORKFLOW_GATES).toContain(gate);
		}
		expect(stateLabel(SOFTWARE_WORKFLOW.states, "in_progress")).toBe("In Progress");
		expect(stateLabel(SOFTWARE_WORKFLOW.states, "nope")).toBe("nope");
	});
});
