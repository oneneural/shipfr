// Planted secrets for the end-to-end tests (ADR 0033). Each is joined at run time from parts, so the source never
// holds one whole and no scanner takes this repository for a leak. None is a real credential.

const join = (...parts: string[]): string => parts.join("");

/** A GitHub token, standing alone. */
export const GITHUB_TOKEN = join("gh", "p_", "Zx9".repeat(12));

/** A Slack token, standing alone. */
export const SLACK_TOKEN = join("xo", "xb-", "1234567890-abcdefGHIJ");

/** A private key block's first line. */
export const PRIVATE_KEY_HEADER = join("-----BEGIN ", "OPENSSH PRIVATE", " KEY-----");

/** A whole private key block, BEGIN to END, over several lines. */
export const PRIVATE_KEY_BLOCK = [
	PRIVATE_KEY_HEADER,
	"b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW",
	"QyNTUxOQAAACBmYWtlZmFrZWZha2VmYWtlZmFrZWZha2VmYWtlZmFrZQAAAJgAAAAA",
	join("-----END ", "OPENSSH PRIVATE", " KEY-----"),
].join("\n");
