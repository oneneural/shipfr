import type { SecretPattern } from "@shipfr/contracts";

// Planted secrets for the tests (ADR 0033). Each is joined at run time from parts, so the source never holds one
// whole and no scanner takes this repository for a leak. None is a real credential.

const join = (...parts: string[]): string => parts.join("");

/** One value of each named pattern, standing alone. */
export const PLANTED: Readonly<Record<Exclude<SecretPattern, "shipfr_credential">, string>> = {
	private_key: privateKeyHeader(),
	aws_access_key: join("AK", "IA", "IOSFODNN7EXAMPLE"),
	github_token: join("gh", "p_", "Zx9".repeat(12)),
	gitlab_token: join("gl", "pat-", "Ab3_".repeat(5)),
	slack_token: join("xo", "xb-", "1234567890-abcdefGHIJ"),
	stripe_key: join("sk", "_live_", "Ab3".repeat(8)),
	anthropic_key: join("sk-", "ant-", "Ab3_".repeat(8)),
	openai_key: join("sk-", "proj-", "Ab3_".repeat(8)),
	npm_token: join("np", "m_", "Ab3".repeat(12)),
	google_api_key: join("AI", "za", "Sy", "Ab3_".repeat(8), "x"),
	jwt: join(
		"ey",
		"JhbGciOiJIUzI1NiJ9.",
		"ey",
		"JzdWIiOiIxMjM0NTY3ODkwIn0.",
		"dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
	),
};

function privateKeyHeader(): string {
	return join("-----BEGIN ", "OPENSSH PRIVATE", " KEY-----");
}

export const planted = {
	privateKeyHeader,
	/** A whole private key block, BEGIN to END, over several lines. */
	privateKeyBlock: (): string =>
		[
			privateKeyHeader(),
			"b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW",
			"QyNTUxOQAAACBmYWtlZmFrZWZha2VmYWtlZmFrZWZha2VmYWtlZmFrZQAAAJgAAAAA",
			join("-----END ", "OPENSSH PRIVATE", " KEY-----"),
		].join("\n"),
	/** A value shaped like the service's token: 32 random bytes in base64url. */
	serviceToken: (): string => join("q7Rk2", "Vx_9LmWp3", "Tz8sYb-1NcDf6Hg4", "JaQeUo0iXwZ5"),
};
