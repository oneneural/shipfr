// The edges of the Nodes the package runs on (`engines.node`, ADR 0002): the entry's check and `shipfr doctor`'s are both
// held to them.

/** Each has no `crypto.randomUUIDv7`, or is older than one that has: 25 never got it, and 26 got it in 26.1.0. */
export const UNSUPPORTED_NODES: readonly string[] = [
	"9.99.99",
	"16.20.2",
	"22.24.0",
	"24.0.0",
	"24.15.9",
	"25.0.0",
	"25.9.0",
	"25.99.0",
	"26.0.0",
	"26.0.9",
];

/** A pre-release counts as its release, so a nightly or a release candidate of a Node it runs on is let through. */
export const SUPPORTED_NODES: readonly string[] = [
	"24.16.0",
	"24.16.1",
	"24.100.0",
	"26.1.0",
	"26.1.0-rc.1",
	"26.15.1",
	"27.0.0",
	"27.0.0-alpha.0.5.0",
	"27.0.0-nightly2026122512ab34cd56",
	"100.0.0",
];
