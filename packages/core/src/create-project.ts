import {
	type CreateProjectInput,
	type CreateProjectResult,
	FORMAT_VERSION,
	type Outcome,
} from "@shipfr/contracts";
import { pathRegistered, registerProject } from "./add-project.ts";
import { parseActor } from "./claims.ts";
import { slugOf } from "./create-issue.ts";
import { windowsNameProblem } from "./doc-paths.ts";
import { childPath, locateHome } from "./home.ts";
import { failure, success } from "./outcome.ts";
import type { DescriptorField, Ports } from "./ports.ts";
import { DESCRIPTOR_FILE } from "./project-view.ts";
import { checkNewFile } from "./secret-writes.ts";
import { wholeSeconds } from "./time.ts";
import { isProjectKey, isSingleLine } from "./values.ts";
import { gitAtWork } from "./worktree.ts";

// `shipfr project create` (ADR 0016): a project folder in the home, with its knowledge beside it, registered.

/** The mounts every new home project declares (ADR 0016 and 0017), each a folder of the same name. */
const HOME_MOUNTS = ["docs", "decisions"] as const;

const FOLDER_MAX = 64;
const FOLDER_FORBIDDEN = /[/\\\p{Cc}]/u;

/**
 * Checks everything, then refuses a key a registered project has and a folder that exists before writing anything.
 * Writes the folder, its mounts' folders and `.shipfr/`, then the descriptor whole (never over another), then
 * registers it as `project add` does. A crash before registering leaves a project `shipfr home` lists as not
 * registered, with its `project add` command.
 */
export async function createProject(
	ports: Ports,
	input: CreateProjectInput,
): Promise<Outcome<CreateProjectResult>> {
	const checked = checkInput(input);
	if (!checked.ok) return checked;
	const { key, name, folder, description, actor } = checked.value;

	const located = await locateHome(ports);
	if (!located.ok) return located;
	const { location, listing, snapshot } = located.value;
	if (listing.kind === "not_a_folder") {
		return failure("invalid_input", `The home ${location.path} is not a folder.`, {
			hint: "Point the home at a folder with `shipfr home set <path>`.",
			details: { path: location.path, reason: "not_a_folder" },
		});
	}

	for (const entry of snapshot.entries) {
		const read = await ports.content.readDescriptor(entry.path);
		if (read.kind === "read" && read.source.ok && read.source.data.key === key) {
			return failure("conflict.key_taken", `A registered project already has the key ${key}.`, {
				hint: "Choose another key; keys are unique among the projects `project create` makes.",
				details: { project: { uid: entry.uid, key, path: entry.path } },
			});
		}
	}

	const root = childPath(listing.real, folder);
	if ((await ports.home.locate(location.path, folder)).kind !== "missing")
		return folderExists(root);
	// A registration whose folder is gone holds the path: registering there would be refused after the write.
	const holder = snapshot.entries.find((entry) => entry.path === root);
	if (holder !== undefined) return pathRegistered(root, holder);

	// A secret in the name or description refuses the project before anything is made (ADR 0033).
	const text = ["---", `key: ${key}`, `name: ${name}`];
	if (description !== undefined) text.push(`description: ${description}`);
	checkNewFile(ports, DESCRIPTOR_FILE, [...text, "---"]);

	const busy = await gitAtWork(ports.git, root);
	if (busy !== null) return busy;
	const inside = [...HOME_MOUNTS, ".shipfr"];
	if ((await ports.home.makeProjectFolder(location.path, folder, inside)) === "exists") {
		return folderExists(root);
	}
	// Its real path, as the registry records paths: the home's real path was only known once it existed.
	const made = (await ports.content.resolveDirectory(location.path, folder)) ?? root;
	const fields: DescriptorField[] = [
		{ key: "schema_version", value: FORMAT_VERSION, quote: false },
		{ key: "uid", value: ports.ids.uuid(), quote: true },
		{ key: "key", value: key, quote: true },
		{ key: "name", value: name, quote: true },
		...(description === undefined ? [] : [{ key: "description", value: description, quote: true }]),
		{ key: "created_at", value: wholeSeconds(ports.clock.now()), quote: true },
		{
			key: "documentation",
			value: HOME_MOUNTS.map((mount) => ({ key: mount, path: mount })),
			quote: false,
		},
	];
	let written: "created" | "exists";
	try {
		written = await ports.content.createDescriptor(made, fields);
	} catch (error) {
		await ports.home.discardProjectFolder(location.path, folder, inside);
		throw error;
	}
	if (written === "exists") return folderExists(made);

	const registered = await registerProject(ports, made, "initialized", actor);
	if (!registered.ok) return registered;
	const git = await ports.home.status(location.path);
	return success(
		{ change: "created", project: registered.value.project, home: { ...location, git } },
		registered.warnings,
	);
}

interface CheckedInput {
	readonly key: string;
	readonly name: string;
	readonly folder: string;
	readonly description: string | undefined;
	/** Who creates it, for the `project.added` event only; null when the caller named no one. */
	readonly actor: string | null;
}

function checkInput(input: CreateProjectInput): Outcome<CheckedInput> {
	const { key } = input;
	if (typeof key !== "string" || !isProjectKey(key)) {
		return failure(
			"invalid_input",
			`The key "${String(key)}" must be 2 to 10 characters: an uppercase letter, then uppercase letters or digits (such as ATL).`,
			{ details: { key } },
		);
	}
	const name = input.name ?? key;
	if (!isSingleLine(name)) {
		return failure("invalid_input", "The project name must be a non-empty single line.", {
			details: { name },
		});
	}
	if (input.description !== undefined && !isSingleLine(input.description)) {
		return failure("invalid_input", "The description must be a non-empty single line.", {
			details: { description: input.description },
		});
	}
	const folder = input.folder ?? (slugOf(name) || key.toLowerCase());
	if (!isHomeFolderName(folder)) {
		return failure(
			"invalid_input",
			`The folder "${folder}" must be one folder name of 1 to ${FOLDER_MAX} characters, not starting with "." and without / or \\.`,
			{ details: { folder } },
		);
	}
	const windows = windowsNameProblem(folder);
	if (windows !== null) {
		return failure("invalid_input", `The folder "${folder}" can't be made: ${windows}.`, {
			hint: "Choose another folder with --folder: ShipFR makes no folder Windows can't hold, so the project opens on every system.",
			details: { folder, reason: "windows_name" },
		});
	}
	let actor: string | null = null;
	if (input.actor !== undefined) {
		const parsed = parseActor(input.actor);
		if (!parsed.ok) return parsed;
		actor = parsed.value;
	}
	return success({ key, name, folder, description: input.description, actor });
}

function folderExists<T>(path: string): Outcome<T> {
	return failure("conflict.folder_exists", `${path} already exists in the home.`, {
		hint: `Choose another folder with --folder, or, if it holds a project, register it with \`shipfr project add\` (it needs a ${DESCRIPTOR_FILE}).`,
		details: { path },
	});
}

/** A folder name directly in the home (ADR 0016): 1 to 64 characters, not starting with ".", without / or \\. */
export function isHomeFolderName(folder: string): boolean {
	return (
		folder.length > 0 &&
		folder.length <= FOLDER_MAX &&
		!folder.startsWith(".") &&
		!FOLDER_FORBIDDEN.test(folder)
	);
}
