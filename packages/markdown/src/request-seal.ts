import { planTextRevision } from "./plan-revision.ts";
import { canonicalJson } from "./review-seal.ts";

/** The first line of a resolution's seal message (ADR 0029): a new form of the message gets a new one. */
const SEAL_HEADER = "shipfr-request-resolution-seal-v1";

/** The frontmatter keys a resolution's seal covers, in the message's order (ADR 0029). `seal` and `extensions` aren't. */
const SEALED_KEYS = [
	"schema_version",
	"uid",
	"id",
	"project_uid",
	"issue_uid",
	"request_uid",
	"request_revision",
	"outcome",
	"option",
	"actor",
	"agent",
	"via",
	"session",
	"created_at",
] as const;

/**
 * The text a request resolution's seal is the HMAC-SHA256 of (ADR 0029), in ADR 0026's form: the header line, then
 * each sealed key's value as read from the frontmatter in canonical JSON (`null` for a key the file lacks), then the
 * text revision of the body (`null` for an empty body). Every line ends with LF.
 */
export function resolutionSealMessage(
	data: Readonly<Record<string, unknown>>,
	body: string,
): string {
	const facts = SEALED_KEYS.map((key) => `${key}=${canonicalJson(data[key])}\n`).join("");
	return `${SEAL_HEADER}\n${facts}body=${canonicalJson(planTextRevision(body))}\n`;
}
