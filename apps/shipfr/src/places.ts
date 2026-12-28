import { isAbsolute, join } from "node:path";

/**
 * The person's own folders a link in a project may be spelled through (`LinkRules.places`): the home folder and the
 * ShipFR home, either of which can itself be a link, while a project's path is recorded as its real one.
 */
export function placesOf({
	home,
	env,
}: {
	readonly home: string;
	readonly env: Readonly<Record<string, string | undefined>>;
}): string[] {
	const projects = env.SHIPFR_PROJECTS_HOME;
	return [
		...(projects === undefined || projects === "" ? [] : [projects]),
		join(home, "ShipFR"),
		home,
	].filter(isAbsolute);
}
