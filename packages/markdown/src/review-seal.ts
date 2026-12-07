import { planTextRevision } from "./plan-revision.ts";

/** The first line of a review's seal message (ADR 0026): a new form of the message gets a new one. */
const SEAL_HEADER = "shipfr-review-seal-v1";

/** The frontmatter keys a review's seal covers, in the message's order (ADR 0026). `seal` and `extensions` aren't. */
const SEALED_KEYS = [
	"schema_version",
	"uid",
	"id",
	"project_uid",
	"issue_uid",
	"decision",
	"plan_revision",
	"reason",
	"move",
	"refused",
	"actor",
	"agent",
	"via",
	"session",
	"created_at",
] as const;

/**
 * The text a review's seal is the HMAC-SHA256 of (ADR 0026): the header line, then each sealed key's value as read
 * from the frontmatter in canonical JSON (mappings' keys sorted, no spaces, non-ASCII as it is; `null` for a key the
 * file lacks), then the plan text revision of the body (`null` for an empty body). Every line ends with LF. So a seal
 * survives a change of line endings or of YAML quoting, and fits only the review it was made for.
 */
export function reviewSealMessage(data: Readonly<Record<string, unknown>>, body: string): string {
	const facts = SEALED_KEYS.map((key) => `${key}=${canonicalJson(data[key])}\n`).join("");
	return `${SEAL_HEADER}\n${facts}body=${canonicalJson(planTextRevision(body))}\n`;
}

/** JSON with every mapping's keys sorted and no spaces; undefined is `null`. */
export function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	if (value instanceof Date) return JSON.stringify(value.toISOString());
	if (value !== null && typeof value === "object") {
		const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
	}
	return JSON.stringify(value ?? null) ?? "null";
}
