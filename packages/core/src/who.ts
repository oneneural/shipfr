// Who is who among the names records and claims carry (ADR 0029, "The same asker"). An agent started without a name of
// its own acts under its person's login name, so a name alone never makes an agent the person, or another agent.

/** Who did something and through what, as a record, a claim or a call names them. */
export interface Attribution {
	readonly actor: string | null;
	readonly agent: string | null;
	/** The MCP session; null outside one, and for a record that doesn't keep it. */
	readonly session: string | null;
	readonly via: string | null;
}

/** A call's checked author as an attribution. */
export function whoOf(author: {
	readonly actor: string;
	readonly via: string;
	readonly agent?: string;
	readonly session?: string;
}): Attribution {
	const { actor, via, agent = null, session = null } = author;
	return { actor, via, agent, session };
}

/**
 * Whether two attributions are one: `same` or `other`, and when the records can't tell, why. `other_session` is one name
 * in two agent sessions, neither with a profile: a restart, or another agent. `name_only` is one name with nothing else
 * to go by, as the plain CLI has, which a person and an agent's shell both use. A caller takes the unclear ones on the
 * side that is safe for what it decides.
 */
export type WhoIsWho = "same" | "other" | "other_session" | "name_only";

/** The one rule: an agent's profile, else its session, is compared with its like; then the name, and never alone. */
export function whoIsWho(a: Attribution, b: Attribution): WhoIsWho {
	if (a.agent !== null && b.agent !== null) return a.agent === b.agent ? "same" : "other";
	if (a.session !== null && a.session === b.session) return "same";
	if (a.actor === null || a.actor !== b.actor) return "other";
	const [agentA, agentB] = [isAgent(a), isAgent(b)];
	if (agentA && agentB) {
		return a.agent === null && b.agent === null ? "other_session" : "name_only";
	}
	if (agentA || agentB) return isPersonVia((agentA ? b : a).via) ? "other" : "name_only";
	return isPersonVia(a.via) === isPersonVia(b.via) ? "same" : "name_only";
}

function isAgent(who: Attribution): boolean {
	return (
		who.agent !== null ||
		who.session !== null ||
		who.via === "mcp" ||
		(who.via?.startsWith("mcp ") ?? false)
	);
}

/**
 * Whether `by` may take back what `asker` asked: the asker itself, or a person from their surface. A stored withdrawal
 * that may be the asker's own (`other_session`) counts too: only a release from before this rule wrote one.
 */
export function mayWithdraw(asker: Attribution, by: Attribution, stored = false): boolean {
	if (isPersonVia(by.via)) return true;
	const who = whoIsWho(asker, by);
	return who === "same" || (stored && who === "other_session");
}

/** The rest of a refused withdrawal's hint: how an asker takes back its own. */
export const ASKER_WITHDRAWS =
	"Its asker withdraws it the way it asked: an agent with its own profile, or in the session that asked; a script on the CLI under the same --actor.";

/**
 * Whether `via` is a person's surface (ADR 0029): the web page, the CLI in a terminal, or MCP elicitation (the client
 * shows the form to its user, not to the model).
 */
export function isPersonVia(via: string | null | undefined): boolean {
	return via === "web" || via === "terminal" || isElicitedVia(via);
}

/** Whether `via` is MCP elicitation's (ADR 0029, call 3): `elicitation`, or `elicitation <client>`. */
function isElicitedVia(via: string | null | undefined): boolean {
	return via === "elicitation" || (via?.startsWith("elicitation ") ?? false);
}
