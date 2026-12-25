import type {
	CreateProjectResult,
	HomeGit,
	HomeInfo,
	HomeLocation,
	HomeProject,
	SetHomeResult,
} from "@shipfr/contracts";
import { columns, count, type HumanContext, labelled, shown, tilde, title } from "./format.ts";
import { plain } from "./plain.ts";

// Human output of `home`, `home set` and `project create` (ADR 0016).

const SOURCE: Readonly<Record<HomeLocation["source"], string>> = {
	env: "from SHIPFR_PROJECTS_HOME",
	config: "set with `shipfr home set`",
	default: "the default",
};

const STATE: Readonly<Record<HomeProject["state"], string>> = {
	registered: "registered",
	unregistered: "not registered",
	registered_elsewhere: "registered elsewhere",
	missing: "missing",
};

export function homeInfo(info: HomeInfo, ctx: HumanContext): string {
	const { style } = ctx;
	const path = tilde(info.path, ctx.home);
	const lines = labelled(
		[
			[
				"Home",
				`${path} ${style.dim(`(${SOURCE[info.source]}${info.exists ? "" : "; not created yet: `shipfr project create` creates it"})`)}`,
			],
			["Git", gitText(info.git, path)],
		],
		style,
	);
	if (info.projects.length === 0) {
		lines.push(
			"",
			info.exists
				? "No projects in the home yet."
				: "No projects in the home yet: `shipfr project create KEY --name NAME` makes one.",
		);
		return `${lines.join("\n")}\n`;
	}
	const table = columns([
		["FOLDER", "KEY", "NAME", ""],
		...info.projects.map((p) => [p.folder, shown(p.key, "-"), shown(p.name, "-"), STATE[p.state]]),
	]).map((line, index) => {
		if (index === 0) return style.dim(line);
		const project = info.projects[index - 1];
		return project !== undefined && project.state !== "registered" ? style.warning(line) : line;
	});
	const hints = info.projects
		.filter((p) => p.hint !== null)
		.map((p) => `${style.bold(plain(p.folder))}: ${plain(p.hint ?? "")}`);
	lines.push(
		"",
		...table,
		"",
		style.dim(count(info.projects.length, "project")),
		...(hints.length > 0 ? ["", ...hints] : []),
	);
	return `${lines.join("\n")}\n`;
}

export function homeSet(result: SetHomeResult, ctx: HumanContext): string {
	const { style } = ctx;
	const lines = labelled(
		[
			["Home", tilde(result.path, ctx.home)],
			["Was", tilde(result.previous, ctx.home)],
		],
		style,
	);
	return `${style.ok("Set")} the home\n${lines.join("\n")}\nProjects already registered stay where they are; \`shipfr project create\` makes new ones here.\n`;
}

export function createResult(result: CreateProjectResult, ctx: HumanContext): string {
	const { style } = ctx;
	const { project, home } = result;
	const homePath = tilde(home.path, ctx.home);
	const lines = labelled(
		[
			["UID", project.uid],
			["Mounts", project.documentation.map((mount) => mount.key).join(", ") || "none"],
			["Home", `${homePath}, ${gitText(home.git, homePath)}`],
		],
		style,
	);
	return `${style.ok("Created")} ${style.bold(title(project))} in ${tilde(project.path, ctx.home)}\n${lines.join("\n")}\n`;
}

/** The home's Git state in words, with what to do when there is something to commit (ShipFR never commits). */
function gitText(git: HomeGit, path: string): string {
	if (git.state === "none") return "not a Git repository";
	if (git.state === "unavailable") return "Git can't be run";
	const branch = git.branch === null ? "detached HEAD" : `branch ${shortRef(git.branch)}`;
	const uncommitted = git.uncommitted ?? 0;
	return uncommitted === 0
		? `${branch}, nothing to commit`
		: `${branch}, ${count(uncommitted, "uncommitted path")}: commit ${uncommitted === 1 ? "it" : "them"} in ${path} when ready (ShipFR doesn't)`;
}

function shortRef(ref: string): string {
	return ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
}
