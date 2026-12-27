import { planTextRevision } from "./plan-revision.ts";
import { canonicalJson } from "./review-seal.ts";

/** The first lines of a control's and an acknowledgement's seal messages (ADR 0030): a new form gets a new one. */
const CONTROL_HEADER = "shipfr-control-seal-v1";
const ACK_HEADER = "shipfr-control-ack-seal-v1";

/** The frontmatter keys a control's seal covers, in the message's order (ADR 0030). `seal` and `extensions` aren't. */
const CONTROL_KEYS = [
	"schema_version",
	"uid",
	"id",
	"project_uid",
	"issue_uid",
	"execution_uid",
	"kind",
	"actor",
	"agent",
	"via",
	"session",
	"created_at",
] as const;

/** The frontmatter keys an acknowledgement's seal covers, in the message's order (ADR 0030). */
const ACK_KEYS = [
	"schema_version",
	"uid",
	"id",
	"project_uid",
	"issue_uid",
	"control_uid",
	"outcome",
	"runner",
	"actor",
	"agent",
	"via",
	"session",
	"created_at",
] as const;

/** The text a control's seal is the HMAC-SHA256 of (ADR 0030), in ADR 0026's form, as a resolution's is. */
export function controlSealMessage(data: Readonly<Record<string, unknown>>, body: string): string {
	return message(CONTROL_HEADER, CONTROL_KEYS, data, body);
}

/** The text an acknowledgement's seal is the HMAC-SHA256 of (ADR 0030), in the same form. */
export function controlAckSealMessage(
	data: Readonly<Record<string, unknown>>,
	body: string,
): string {
	return message(ACK_HEADER, ACK_KEYS, data, body);
}

/** The header, each sealed key's value in canonical JSON (`null` when absent), then the body's text revision. */
function message(
	header: string,
	keys: readonly string[],
	data: Readonly<Record<string, unknown>>,
	body: string,
): string {
	const facts = keys.map((key) => `${key}=${canonicalJson(data[key])}\n`).join("");
	return `${header}\n${facts}body=${canonicalJson(planTextRevision(body))}\n`;
}
