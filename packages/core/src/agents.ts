import {
	type AddAgentInput,
	AGENT_LIMITS,
	type AgentChange,
	type AgentList,
	type AgentProfile,
	type Outcome,
	type ShipfrError,
} from "@shipfr/contracts";
import { text } from "./edit-values.ts";
import { failure, success } from "./outcome.ts";
import type { AgentStore, AgentsDecision, Clock } from "./ports.ts";

/** A profile's name (ADR 0014): a lowercase letter, then lowercase letters, digits and `-`, at most 32 in all. */
export const AGENT_NAME = /^[a-z][a-z0-9-]{0,31}$/;

/** A control character; a profile's notes may hold tabs and line breaks, and no other. */
const CONTROL = /\p{Cc}/u;

/** Every profile, in the order they were added; reads only, never creates the file. */
export async function listAgents(store: AgentStore): Promise<Outcome<AgentList>> {
	const { agents } = await store.read();
	return success({ agents, path: store.path });
}

/** One profile by its name; an unknown one is `not_found.agent` with the known names. */
export async function showAgent(
	store: AgentStore,
	input: { readonly name: unknown },
): Promise<Outcome<AgentProfile>> {
	const name = agentName(input.name);
	if (!name.ok) return name;
	const { agents } = await store.read();
	const found = agents.find((agent) => agent.name === name.value);
	return found === undefined
		? { ok: false, error: unknownAgent(name.value, agents) }
		: success(found);
}

/** Adds a profile under the profiles' lock; a name in use is `conflict.agent_exists`. */
export async function addAgent(
	ports: { readonly agents: AgentStore; readonly clock: Clock },
	input: AddAgentInput,
): Promise<Outcome<AgentChange>> {
	const parsed = parseAgent(input, ports.clock.now().toISOString());
	if (!parsed.ok) return parsed;
	const agent = parsed.value;
	const decided = await ports.agents.update((current): AgentsDecision => {
		const existing = current.agents.find((a) => a.name === agent.name);
		if (existing === undefined) return { kind: "add", agent };
		return {
			kind: "refuse",
			error: {
				code: "conflict.agent_exists",
				message: `An agent profile named ${agent.name} already exists, so nothing was added.`,
				hint: `Pick another name, or remove it first with \`shipfr agent remove ${agent.name}\`.`,
				details: { name: agent.name, agent: existing },
			},
		};
	});
	return changeOf(decided, "added");
}

/** Removes a profile under the profiles' lock and changes nothing else (ADR 0014). */
export async function removeAgent(
	store: AgentStore,
	input: { readonly name: unknown },
): Promise<Outcome<AgentChange>> {
	const name = agentName(input.name);
	if (!name.ok) return name;
	const decided = await store.update((current): AgentsDecision => {
		const found = current.agents.find((agent) => agent.name === name.value);
		if (found !== undefined) return { kind: "remove", agent: found };
		return { kind: "refuse", error: unknownAgent(name.value, current.agents) };
	});
	return changeOf(decided, "removed");
}

function changeOf(decided: AgentsDecision, change: AgentChange["change"]): Outcome<AgentChange> {
	if (decided.kind === "refuse") return { ok: false, error: decided.error };
	return success({ change, agent: decided.agent });
}

/** `not_found.agent` for a name, listing the known ones in `details.agents` so a caller can pick. */
function unknownAgent(name: string, agents: readonly AgentProfile[]): ShipfrError {
	const names = agents.map((agent) => agent.name);
	return {
		code: "not_found.agent",
		message: `There is no agent profile named ${name}.`,
		hint:
			names.length === 0
				? `No profiles exist yet: add one with \`shipfr agent add ${name}\`.`
				: `Known profiles: ${names.join(", ")}. Add one with \`shipfr agent add ${name}\`.`,
		details: { name, agents: names },
	};
}

/** A profile name as given, checked against `AGENT_NAME`. */
function agentName(given: unknown): Outcome<string> {
	if (typeof given !== "string" || !AGENT_NAME.test(given)) {
		return failure(
			"invalid_input",
			`${JSON.stringify(given)} is not an agent profile name: use 1 to ${AGENT_LIMITS.name} characters, a lowercase letter, then lowercase letters, digits and -, such as ship-cl.`,
			{ details: { field: "name", value: given ?? null } },
		);
	}
	return success(given);
}

/** A new profile from its input, checked; `added_at` is now. */
function parseAgent(input: AddAgentInput, now: string): Outcome<AgentProfile> {
	const name = agentName(input.name);
	if (!name.ok) return name;
	let client: string | null = null;
	if (input.client !== undefined) {
		const checked = text("client", input.client);
		if (!checked.ok) return checked;
		if (checked.value.length > AGENT_LIMITS.client) {
			return tooLong("client", checked.value.length, AGENT_LIMITS.client);
		}
		client = checked.value;
	}
	let notes: string | null = null;
	if (input.notes !== undefined) {
		if (typeof input.notes !== "string" || CONTROL.test(input.notes.replace(/[\t\n\r]/g, ""))) {
			return failure(
				"invalid_input",
				"The notes hold a control character; use plain text, tabs and line breaks.",
				{ details: { field: "notes" } },
			);
		}
		if (input.notes.length > AGENT_LIMITS.notes) {
			return tooLong("notes", input.notes.length, AGENT_LIMITS.notes);
		}
		notes = input.notes;
	}
	return success({ name: name.value, client, notes, added_at: now });
}

function tooLong<T>(field: string, length: number, max: number): Outcome<T> {
	const error: ShipfrError = {
		code: "invalid_input",
		message: `The ${field} is ${length} characters long; use at most ${max}.`,
		details: { field, length, max },
	};
	return { ok: false, error };
}
