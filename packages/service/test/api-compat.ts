// ADR 0035, the promise within a major: what a newer reference may not do to a released one. Each finding is one line
// naming the route (or the component) and what broke, so a failing test says what to put back.

type Node = Readonly<Record<string, unknown>>;

const VERBS = ["get", "put", "post", "delete", "patch", "head", "options"] as const;

/** The ways the current reference breaks a client written for the released one; empty when it keeps the promise. */
export function incompatibilities(released: Node, current: Node): string[] {
	const found: string[] = [];
	const oldPaths = object(released.paths);
	const newPaths = object(current.paths);
	for (const [path, oldItem] of Object.entries(oldPaths)) {
		for (const verb of VERBS) {
			const oldOperation = object(object(oldItem)[verb]);
			if (Object.keys(oldOperation).length === 0) continue;
			const where = `${verb.toUpperCase()} ${path}`;
			const newOperation = object(object(newPaths[path])[verb]);
			if (Object.keys(newOperation).length === 0) {
				found.push(`${where}: removed`);
				continue;
			}
			operation(where, oldOperation, newOperation, found);
		}
	}
	components(object(released.components), object(current.components), found);
	return found;
}

function operation(where: string, old: Node, cur: Node, found: string[]): void {
	const oldBody = object(old.requestBody);
	const newBody = object(cur.requestBody);
	if (Object.keys(oldBody).length > 0) {
		if (oldBody.required !== true && newBody.required === true) {
			found.push(`${where}: the body became required`);
		}
		const oldSchema = bodySchema(oldBody);
		const newSchema = bodySchema(newBody);
		if (oldSchema !== undefined) {
			if (newSchema === undefined) found.push(`${where} body: removed`);
			else accepts(`${where} body`, oldSchema, newSchema, found);
		}
	}
	parameters(where, list(old.parameters), list(cur.parameters), found);
	// A status a client handled is kept; a new one is a new failure case, as a new code is.
	const newStatuses = Object.keys(object(cur.responses));
	for (const status of Object.keys(object(old.responses))) {
		if (!newStatuses.includes(status)) found.push(`${where}: no longer answers ${status}`);
	}
	access(where, object(old["x-shipfr-access"]), object(cur["x-shipfr-access"]), found);
	// A page's routes are the web app's, which the same service serves, so a page never meets another version's;
	// every other caller keeps each way in it had.
	const schemes = (security: unknown): string[] =>
		list(security)
			.flatMap((entry) => Object.keys(object(entry)))
			.filter((name) => name !== "browser");
	const kept = schemes(cur.security);
	for (const scheme of schemes(old.security)) {
		if (!kept.includes(scheme)) found.push(`${where}: no longer open to ${scheme}`);
	}
	guard(where, old["x-shipfr-guard"], cur["x-shipfr-guard"], bodySchema(oldBody), found);
}

/** A read stays a read for the read token, and a read that writes with a key keeps that key. */
function access(where: string, old: Node, cur: Node, found: string[]): void {
	if (old.class === "read" && cur.class === "write") found.push(`${where}: a read became a write`);
	if (old.class === "read" && cur.write_when !== old.write_when && cur.write_when !== undefined) {
		found.push(`${where}: writes with ${String(cur.write_when)} now`);
	}
}

/** Each parameter is still taken, none became required, and no new one is required. */
function parameters(where: string, old: unknown[], cur: unknown[], found: string[]): void {
	const key = (parameter: unknown): string => {
		const node = object(parameter);
		return node.$ref === undefined ? `${String(node.in)} ${String(node.name)}` : String(node.$ref);
	};
	const current = new Map(cur.map((parameter) => [key(parameter), object(parameter)]));
	const before = new Map(old.map((parameter) => [key(parameter), object(parameter)]));
	for (const [name, parameter] of before) {
		const now = current.get(name);
		if (now === undefined) found.push(`${where} parameter ${name}: removed`);
		else if (parameter.required !== true && now.required === true) {
			found.push(`${where} parameter ${name}: became required`);
		}
	}
	for (const [name, parameter] of current) {
		if (!before.has(name) && parameter.required === true) {
			found.push(`${where} parameter ${name}: a new required parameter`);
		}
	}
}

/** No guard: what a call meets on a route, or in a mode, that has none. */
const NONE: Node = { class: "none", fields: [] };

/**
 * Whether a guard's class may become another within a major: the same, a required revision made optional, or the guard
 * gone (`none`). A guard where there was none is a break: a client written for the release sends nothing for it.
 */
function looser(from: string, to: string): boolean {
	return (
		from === to || to === "none" || (from === "revision_required" && to === "revision_optional")
	);
}

/** The guard a call in one mode meets: the mode's own, the guard's when it holds always or in that mode, or none. */
function applying(guard: Node | undefined, when: string | undefined): Node {
	if (guard === undefined) return NONE;
	const mode = list(guard.modes)
		.map(object)
		.find((candidate) => JSON.stringify(candidate.when) === when);
	if (mode !== undefined) return mode;
	if (guard.when === undefined) return guard;
	return JSON.stringify(guard.when) === when ? guard : NONE;
}

/**
 * A guard may change only by loosening (ADR 0035): a required revision made optional, a new optional field (such as an
 * idempotency key), a mode or the whole guard gone. Each mode either reference names, and a call in none of them, is
 * compared on its own: what it meets now against what it met. Any other change is a break: another class (`state` to
 * `claim`, `revision_optional` to `revision_required`, none to any), a field it read renamed or gone, or a new field a
 * required revision reads. A mode of an input key the release refused (`oldBody` is closed and hasn't it) is new: no
 * call it answered is in that mode.
 */
function guard(
	where: string,
	oldValue: unknown,
	newValue: unknown,
	oldBody: Node | undefined,
	found: string[],
): void {
	if (newValue === undefined) return;
	const old = oldValue === undefined ? undefined : object(oldValue);
	const cur = object(newValue);
	const at = `${where} guard`;
	const whens = new Set<string>();
	for (const g of [old, cur]) {
		if (g === undefined) continue;
		if (g.when !== undefined) whens.add(JSON.stringify(g.when));
		for (const mode of list(g.modes)) whens.add(JSON.stringify(object(mode).when));
	}
	// A call in none of the named modes meets the guard that holds always, if any.
	guardPart(`${at} otherwise`, applying(old, undefined), applying(cur, undefined), found);
	for (const when of [...whens].sort()) {
		if (oldBody !== undefined && Object.keys(JSON.parse(when)).some((key) => refused(oldBody, key)))
			continue;
		guardPart(`${at} when ${when}`, applying(old, when), applying(cur, when), found);
	}
}

/** Whether a released body refused this top-level key: it is closed to other keys, and doesn't name it. */
function refused(body: Node, key: string): boolean {
	const [name = ""] = key.split(".");
	return body.additionalProperties === false && !Object.hasOwn(object(body.properties), name);
}

/** What one call meets against what it met: the class, and the fields it reads. */
function guardPart(at: string, old: Node, cur: Node, found: string[]): void {
	const from = String(old.class);
	const to = String(cur.class);
	if (!looser(from, to)) found.push(`${at}: ${from} became ${to}`);
	if (to === "none") return;
	const was = strings(old.fields);
	const now = strings(cur.fields);
	if (from !== "none") {
		for (const field of was) {
			if (!now.includes(field)) found.push(`${at}: no longer reads ${field}`);
		}
	}
	if (to === "revision_required") {
		for (const field of now) {
			if (!was.includes(field)) found.push(`${at}: needs ${field} now`);
		}
	}
}

/** The envelope, the error codes with their categories and the categories' statuses, and the ways to sign in. */
function components(old: Node, cur: Node, found: string[]): void {
	const oldSchemas = object(old.schemas);
	const newSchemas = object(cur.schemas);
	for (const name of ["Outcome", "Success", "Failure", "ShipfrError"]) {
		if (oldSchemas[name] === undefined) continue;
		if (newSchemas[name] === undefined) found.push(`components.schemas.${name}: removed`);
		else
			answers(
				`components.schemas.${name}`,
				object(oldSchemas[name]),
				object(newSchemas[name]),
				found,
			);
	}
	const oldErrors = object(old["x-shipfr-errors"]);
	const newErrors = object(cur["x-shipfr-errors"]);
	for (const [code, category] of Object.entries(oldErrors)) {
		if (!Object.hasOwn(newErrors, code)) found.push(`error ${code}: removed`);
		else if (newErrors[code] !== category) {
			found.push(
				`error ${code}: its category changed from ${String(category)} to ${String(newErrors[code])}`,
			);
		}
	}
	const oldStatuses = object(old["x-shipfr-statuses"]);
	const newStatuses = object(cur["x-shipfr-statuses"]);
	for (const [category, status] of Object.entries(oldStatuses)) {
		if (newStatuses[category] !== status) {
			found.push(
				`category ${category}: its status changed from ${String(status)} to ${String(newStatuses[category])}`,
			);
		}
	}
	for (const scheme of Object.keys(object(old.securitySchemes))) {
		if (!Object.hasOwn(object(cur.securitySchemes), scheme)) {
			found.push(`components.securitySchemes.${scheme}: removed`);
		}
	}
}

/** An answer keeps every key it had, every key it always had, and each fixed value. */
function answers(where: string, old: Node, cur: Node, found: string[]): void {
	if (old.const !== undefined && JSON.stringify(old.const) !== JSON.stringify(cur.const)) {
		found.push(`${where}: changed from ${JSON.stringify(old.const)}`);
	}
	if (old.$ref !== undefined && old.$ref !== cur.$ref)
		found.push(`${where}: changed from ${String(old.$ref)}`);
	const oldOptions = list(old.oneOf ?? old.anyOf);
	const newOptions = list(cur.oneOf ?? cur.anyOf).map((option) => JSON.stringify(option));
	for (const option of oldOptions) {
		if (!newOptions.includes(JSON.stringify(option)))
			found.push(`${where}: lost ${JSON.stringify(option)}`);
	}
	const newProperties = object(cur.properties);
	for (const [key, value] of Object.entries(object(old.properties))) {
		if (!Object.hasOwn(newProperties, key)) found.push(`${where}.${key}: removed`);
		else answers(`${where}.${key}`, object(value), object(newProperties[key]), found);
	}
	const required = strings(cur.required);
	for (const key of strings(old.required)) {
		if (!required.includes(key)) found.push(`${where}.${key}: no longer always there`);
	}
}

const LOWER = ["minimum", "exclusiveMinimum", "minLength", "minItems", "minProperties"] as const;
const UPPER = ["maximum", "exclusiveMaximum", "maxLength", "maxItems", "maxProperties"] as const;

/**
 * Whether the current input schema takes every value the released one took (JSON Schema, as the reference holds it):
 * no key removed, none made required or added as required, no type, enum value or bound narrowed, no object closed.
 */
function accepts(where: string, old: Node, cur: Node, found: string[]): void {
	const oldOptions = list(old.anyOf ?? old.oneOf);
	if (oldOptions.length > 0) {
		const { anyOf: _any, oneOf: _one, ...rest } = old;
		for (const option of oldOptions) accepts(where, { ...rest, ...object(option) }, cur, found);
		return;
	}
	const newOptions = list(cur.anyOf ?? cur.oneOf);
	if (newOptions.length > 0) {
		const { anyOf: _any, oneOf: _one, ...rest } = cur;
		let best: string[] | undefined;
		for (const option of newOptions) {
			const tried: string[] = [];
			accepts(where, old, { ...rest, ...object(option) }, tried);
			if (best === undefined || tried.length < best.length) best = tried;
			if (tried.length === 0) return;
		}
		found.push(...(best ?? []));
		return;
	}
	const newTypes = types(cur.type);
	if (newTypes !== undefined) {
		const oldTypes = types(old.type);
		if (oldTypes === undefined) found.push(`${where}: now only ${newTypes.join(" or ")}`);
		else {
			for (const type of oldTypes) {
				const taken =
					newTypes.includes(type) || (type === "integer" && newTypes.includes("number"));
				if (!taken) found.push(`${where}: no longer takes ${type}`);
			}
		}
	}
	const values = (node: Node): unknown[] | undefined =>
		Array.isArray(node.enum) ? node.enum : node.const !== undefined ? [node.const] : undefined;
	const newValues = values(cur);
	if (newValues !== undefined) {
		const oldValues = values(old);
		const taken = new Set(newValues.map((value) => JSON.stringify(value)));
		if (oldValues === undefined) found.push(`${where}: now only ${[...taken].join(", ")}`);
		else {
			for (const value of oldValues) {
				if (!taken.has(JSON.stringify(value)))
					found.push(`${where}: no longer takes ${JSON.stringify(value)}`);
			}
		}
	}
	for (const bound of LOWER) {
		const was = old[bound];
		const now = cur[bound];
		if (typeof now === "number" && (typeof was !== "number" || now > was)) {
			found.push(`${where}: ${bound} rose to ${now}`);
		}
	}
	for (const bound of UPPER) {
		const was = old[bound];
		const now = cur[bound];
		if (typeof now === "number" && (typeof was !== "number" || now < was)) {
			found.push(`${where}: ${bound} fell to ${now}`);
		}
	}
	for (const key of ["pattern", "format"] as const) {
		if (cur[key] !== undefined && cur[key] !== old[key]) found.push(`${where}: its ${key} changed`);
	}
	const oldProperties = object(old.properties);
	const newProperties = object(cur.properties);
	for (const [key, value] of Object.entries(oldProperties)) {
		if (!Object.hasOwn(newProperties, key)) {
			if (cur.properties !== undefined || cur.additionalProperties === false) {
				found.push(`${where}.${key}: removed`);
			}
			continue;
		}
		accepts(`${where}.${key}`, object(value), object(newProperties[key]), found);
	}
	const wasRequired = strings(old.required);
	for (const key of strings(cur.required)) {
		if (wasRequired.includes(key)) continue;
		found.push(
			Object.hasOwn(oldProperties, key)
				? `${where}.${key}: became required`
				: `${where}.${key}: a new required key`,
		);
	}
	if (cur.additionalProperties === false && old.additionalProperties !== false) {
		found.push(`${where}: no longer takes other keys`);
	}
	const oldExtra = old.additionalProperties;
	const newExtra = cur.additionalProperties;
	if (isNode(newExtra)) accepts(`${where}.*`, isNode(oldExtra) ? oldExtra : {}, newExtra, found);
	if (isNode(cur.propertyNames)) {
		accepts(
			`${where} key`,
			isNode(old.propertyNames) ? old.propertyNames : {},
			cur.propertyNames,
			found,
		);
	}
	if (isNode(cur.items))
		accepts(`${where}[]`, isNode(old.items) ? old.items : {}, cur.items, found);
}

function bodySchema(body: Node): Node | undefined {
	const schema = object(object(body.content)["application/json"]).schema;
	return isNode(schema) ? schema : undefined;
}

function types(value: unknown): string[] | undefined {
	if (typeof value === "string") return [value];
	return Array.isArray(value) ? value.map(String) : undefined;
}

function isNode(value: unknown): value is Node {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function object(value: unknown): Node {
	return isNode(value) ? value : {};
}

function list(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

function strings(value: unknown): string[] {
	return list(value).map(String);
}
