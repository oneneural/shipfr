import type { ShipfrApi } from "./api.ts";

/**
 * The secret patterns (ADR 0033): high-confidence formats only, each with a stable name a refusal or warning gives,
 * never the value. `shipfr_credential` is one of ShipFR's own live credentials (the service token, a holder token).
 */
export const SECRET_PATTERNS = [
	"private_key",
	"aws_access_key",
	"github_token",
	"gitlab_token",
	"slack_token",
	"stripe_key",
	"anthropic_key",
	"openai_key",
	"npm_token",
	"google_api_key",
	"jwt",
	"shipfr_credential",
] as const;

export type SecretPattern = (typeof SECRET_PATTERNS)[number];

/** Each pattern's name for a person, as a client's confirmation says it (`This looks like a secret (GitHub token).`). */
export const SECRET_PATTERN_LABELS: Readonly<Record<SecretPattern, string>> = {
	private_key: "private key",
	aws_access_key: "AWS access key",
	github_token: "GitHub token",
	gitlab_token: "GitLab token",
	slack_token: "Slack token",
	stripe_key: "Stripe key",
	anthropic_key: "Anthropic key",
	openai_key: "OpenAI key",
	npm_token: "npm token",
	google_api_key: "Google API key",
	jwt: "JSON Web Token",
	shipfr_credential: "ShipFR credential",
};

/**
 * Where a secret is, as `content.secret`, `content.secret_allowed` and `content.secret_suspected` say it: the file
 * (relative to the project root), the part of it (`body`, a frontmatter key, or `file` for a whole file written as
 * given), the pattern and the 1-based line. Never the value.
 */
export interface SecretDetails {
	readonly path: string;
	readonly field?: string;
	readonly pattern: SecretPattern;
	readonly line: number;
}

/**
 * What every input that writes text to a project file takes (ADR 0033): `allow_secret: true` writes a secret the write
 * would add, instead of refusing it with `content.secret`; the result then warns `content.secret_allowed`.
 */
export interface SecretAllowance {
	readonly allow_secret?: boolean;
}

/**
 * The API methods that write text to a project file, whose input takes `allow_secret` (ADR 0033): each refuses a secret
 * it would add with `content.secret` unless the call says `allow_secret`.
 */
export const SECRET_WRITE_METHODS = [
	"editIssue",
	"bulkEditIssues",
	"createIssue",
	"addComment",
	"addGitLink",
	"reviewPlan",
	"addEvidence",
	"askRequest",
	"answerRequest",
	"withdrawRequest",
	"cancelExecution",
	"retryExecution",
	"ackControl",
	"createMilestone",
	"editMilestone",
	"createEpic",
	"editEpic",
	"createCycle",
	"editCycle",
	"createRelease",
	"editRelease",
	"saveView",
	"editView",
	"claimIssue",
	"releaseClaim",
	"createDoc",
	"updateDoc",
	"appendDoc",
	"renameDoc",
	"createProject",
	"addProject",
	"startExecution",
	"resumeExecution",
	"postProgress",
	"postHandoff",
	"submitIssue",
	"importBacklog",
	"importBundle",
	"importFile",
] as const satisfies readonly (keyof ShipfrApi)[];

export type SecretWriteMethod = (typeof SECRET_WRITE_METHODS)[number];
