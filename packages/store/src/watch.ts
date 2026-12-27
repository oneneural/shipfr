import { type FSWatcher, lstatSync, readdirSync, realpathSync, statSync, watch } from "node:fs";
import { platform } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import {
	COMMENTS_SCOPE,
	CONTROLS_SCOPE,
	EVIDENCE_SCOPE,
	GIT_LINKS_SCOPE,
	REQUESTS_SCOPE,
	REVIEWS_SCOPE,
	type WatchMount,
} from "@shipfr/core";
import { scanMount } from "./documents.ts";
import { errorCode } from "./io-failure.ts";
import { type LinkRules, linkOut } from "./project-links.ts";

/**
 * The most folders of a project's mounts watched one by one with `fs.watch` (SHIP-13.12), shallowest first, where
 * mounts aren't watched recursively (Linux; macOS and Windows watch each mount recursively). The files of the rest are still compared by
 * `checkDocuments()`, so a change there shows within a check's interval.
 */
export const MOUNT_FOLDER_CAP = 256;

/**
 * What a project's folders report. A hint only says where to look; what changed is decided by reading the files.
 * - `names`: these entries of `.shipfr/issues/` may have changed; none: only the project's own files,
 *   `.shipfr/project.md`, a workflow file in `.shipfr/workflows/` (SHIP-272) or a milestone file in
 *   `.shipfr/milestones/` (SHIP-282.11). A comment file in `.shipfr/comments/` is named `comments/<name>`, which no
 *   issue file can be, and `comments/` alone says to look at every comment file (ADR 0021, SHIP-300.5). A review file
 *   in `.shipfr/reviews/` is named `reviews/<name>`, and `reviews/` says to look at every one (ADR 0026); an evidence
 *   file in `.shipfr/evidence/` likewise, as `evidence/<name>` and `evidence/`, and a Git link file in
 *   `.shipfr/git-links/` as `git-links/<name>` and `git-links/` (ADR 0028), and a request or resolution file in
 *   `.shipfr/requests/` as `requests/<name>` and `requests/` (ADR 0029);
 *   `.shipfr/controls/` as `controls/<name>` and `controls/` (ADR 0030).
 * - `all`: look at every file: the system gave no name, or `.shipfr/issues/` appeared, went or was replaced.
 * - `failed`: a watcher reported an error; both are closed, and nothing more is reported.
 */
export type FolderHint =
	| { readonly kind: "names"; readonly names: readonly string[]; readonly changedAt?: number }
	| {
			readonly kind: "all";
			readonly reason: "unnamed" | "issues_folder";
			readonly changedAt?: number;
	  }
	| { readonly kind: "failed"; readonly message: string }
	| DocumentsHint;

/**
 * What a project's mount folders report (SHIP-13.12), with paths relative to the project root:
 * - `paths` a list: these documents may have changed; `unwatched` lists those of them in folders beyond the cap,
 *   which no file event could have named (only from `checkDocuments()`).
 * - `paths` `all`: look at every document: the system gave no name (`unnamed`), or a folder of a mount appeared, went
 *   or was replaced, or a mount itself did (`folders`); the watched folders have already followed.
 */
export type DocumentsHint =
	| {
			readonly kind: "documents";
			readonly paths: readonly string[];
			readonly unwatched: readonly string[];
			/** From a check only: see `check()`. */
			readonly changedAt?: number;
	  }
	| { readonly kind: "documents"; readonly paths: "all"; readonly reason: "unnamed" | "folders" };

export interface FolderWatch {
	/**
	 * Whether the folders are still the ones being watched: the same `.shipfr/`, `.shipfr/issues/`,
	 * `.shipfr/workflows/`, `.shipfr/milestones/`, `.shipfr/comments/`, `.shipfr/reviews/`, `.shipfr/evidence/`, `.shipfr/git-links/`, `.shipfr/requests/` and `.shipfr/controls/` (device, inode and birth
	 * time), each watched
	 * if it exists. False after a folder was moved,
	 * deleted or replaced, when a watcher may have gone quiet without an error (macOS does that after a move), so the
	 * caller should watch again.
	 */
	current(): boolean;
	/**
	 * Compares the watched files' stats (inode, size, modification and change time) with the last check, or with the
	 * moment the watch started, and keeps the new ones: the names that differ (none: only `.shipfr/project.md`, a
	 * workflow file or a milestone file; `comments/<name>` for a comment file, `comments/` when `.shipfr/comments/`
	 * appeared, went or was replaced; the same for `reviews/`, `evidence/`, `git-links/`, `requests/` and `controls/`), `all` when `.shipfr/issues/` appeared, went or was replaced, or null when nothing differs. It
	 * finds a change whose file event the system dropped (macOS, a busy fseventsd). An edit in place that keeps the size
	 * within one tick of the clock that stamps the times (15.6 ms on Windows) of the last check has the same stats, so
	 * only its file event tells it. It reads no file's content and writes nothing. After
	 * `close()` it gives null. A hint from a check carries `changedAt`, the newest change time (ms since the epoch) of
	 * what differs, when a file or folder that is there now tells it: a change that recent may still have its file
	 * event on the way (SHIP-282.10).
	 */
	check(): FolderHint | null;
	/**
	 * The same for the documents of the mounts (SHIP-13.12): walks each mount as `doc list` does (excluded folders
	 * never entered, nothing opened) and compares each document's stats and the set of folders with the last check.
	 * A changed folder set re-arms the folder watchers first and gives `all` (reason `folders`).
	 */
	checkDocuments(): DocumentsHint | null;
	/** Watches these mounts from now on: only the folders that differ are opened or closed. */
	mounts(next: readonly WatchMount[]): void;
	/** How many folders the mounts hold, and how many of them are watched (at most the cap; all when recursive). */
	folders(): { readonly total: number; readonly watched: number };
	close(): void;
}

export interface WatchOptions {
	/** The most mount folders watched one by one; default `MOUNT_FOLDER_CAP`. */
	readonly mountFolderCap?: number;
	/**
	 * Whether each folder mount is watched by one recursive watcher on its own folder rather than folder by folder.
	 * Default: on macOS, where closing a watcher blocks the event loop while libuv rebuilds the process's one FSEvents
	 * stream (up to seconds each while `fseventsd` is busy, ADR 0006), so a mount costs one close, not one per folder;
	 * and on Windows, which watches a tree itself and holds no handle below (ADR 0036). On Linux a recursive watch arms
	 * every folder below, excluded ones included, so folders are watched one by one, never an excluded one.
	 */
	readonly recursive?: boolean;
	/**
	 * Whether every folder of the project is watched through one recursive watcher on the project root, its events
	 * routed here to each folder's listener, rather than by a watcher of its own. Default: on Windows only, where a
	 * handle open on a folder stops every folder above it from being renamed (a project moved for a relocate, a
	 * restore), while the root's own handle, opened with delete sharing, doesn't stop the root's move. A folder outside
	 * the root's tree (a mount reached through a link) still gets a watcher of its own.
	 */
	readonly shared?: boolean;
	/** `LinkRules.places`: the person's own folders an absolute link may be spelled through. */
	readonly places?: readonly string[];
	/** Tests only: what opens a watcher, to see which folders are watched. */
	readonly watch?: (
		path: string,
		listener: (type: string, name: string | null) => void,
		recursive: boolean,
	) => FSWatcher;
}

/**
 * Watches `<root>/.shipfr/`, `<root>/.shipfr/issues/`, `<root>/.shipfr/workflows/` and `<root>/.shipfr/milestones/`
 * with `node:fs.watch`, not recursively. Names starting with `.` (the store's temporary files) and names not ending in
 * `.md` are not reported, as `listIssueFiles` doesn't list them; a workflow file is reported as the project's own files
 * changing (`names: []`, SHIP-272), since which workflow counts is the descriptor's to say, and so is a milestone file
 * (SHIP-282.11), which no issue's file holds. A comment file in `.shipfr/comments/` is reported as `comments/<name>`,
 * and an unnamed event there, or the folder coming or going, as `comments/` (ADR 0021, SHIP-300.5); a review file in
 * `.shipfr/reviews/` likewise, as `reviews/<name>` and `reviews/` (ADR 0026), an evidence file in
 * `.shipfr/evidence/` as `evidence/<name>` and `evidence/`, and a Git link file in `.shipfr/git-links/` as
 * `git-links/<name>` and `git-links/` (ADR 0028), and a request or resolution file in `.shipfr/requests/` as
 * `requests/<name>` and `requests/` (ADR 0029). A folder that
 * doesn't exist yet isn't watched: the four are picked up when `.shipfr/` reports them, and `current()` turns false
 * when any appears.
 *
 * With `mounts`, it also watches the mounts' documents (SHIP-13.12). On macOS and Windows (`recursive`), each folder
 * mount by one recursive watcher on its folder, dropping any path under an excluded one before anything else; on
 * Linux each folder the walk of a mount enters (`scanMount`, so never an excluded one), one by one, up to the cap. A
 * file mount watches its folder, not recursively, for its own name only.
 *
 * On Windows (`shared`), each of those watchers is a route of one recursive watcher on the project root, so no handle
 * is held below the root and the project, its `.shipfr/` or a mount can be moved while it is watched (ADR 0036).
 *
 * A folder reached through a link out of the project counts as one that isn't there: never watched, nor looked at
 * (SHIP-709).
 */
export function watchProjectFolders(
	root: string,
	onHint: (hint: FolderHint) => void,
	mounts: readonly WatchMount[] = [],
	options: WatchOptions = {},
): FolderWatch {
	const startWatch =
		options.watch ??
		((path: string, listener: (type: string, name: string | null) => void, recursive: boolean) =>
			watch(path, { persistent: true, recursive }, listener));
	const cap = options.mountFolderCap ?? MOUNT_FOLDER_CAP;
	const os = platform();
	const shared = options.shared ?? os === "win32";
	const recursive = options.recursive ?? (os === "darwin" || os === "win32");
	const rules: LinkRules = { places: options.places ?? [] };
	const leadsOut: LeadsOut = (path) => linkOut(root, path, rules) !== null;
	const identity = (path: string): string | null => (leadsOut(path) ? null : identityOf(path));
	const scanNow = (): MountsScan => scanMounts(root, mountSet, cap, recursive, rules);
	const shipfr = join(root, ".shipfr");
	const issues = join(shipfr, "issues");
	const workflows = join(shipfr, "workflows");
	const milestones = join(shipfr, "milestones");
	const epics = join(shipfr, "epics");
	const cycles = join(shipfr, "cycles");
	const releases = join(shipfr, "releases");
	const views = join(shipfr, "views");
	const comments = join(shipfr, "comments");
	const reviews = join(shipfr, "reviews");
	const evidence = join(shipfr, "evidence");
	const gitLinks = join(shipfr, "git-links");
	const requests = join(shipfr, "requests");
	const controls = join(shipfr, "controls");
	let closed = false;
	let top: Watcher | null = null;
	let inner: Watcher | null = null;
	let flows: Watcher | null = null;
	let marks: Watcher | null = null;
	let plans: Watcher | null = null;
	let rounds: Watcher | null = null;
	let ships: Watcher | null = null;
	let lenses: Watcher | null = null;
	let notes: Watcher | null = null;
	let verdicts: Watcher | null = null;
	let proofs: Watcher | null = null;
	let links: Watcher | null = null;
	let asks: Watcher | null = null;
	let stops: Watcher | null = null;
	let topId = identity(shipfr);
	let innerId = identity(issues);
	let flowsId = identity(workflows);
	let marksId = identity(milestones);
	let plansId = identity(epics);
	let roundsId = identity(cycles);
	let shipsId = identity(releases);
	let lensesId = identity(views);
	let notesId = identity(comments);
	let verdictsId = identity(reviews);
	let proofsId = identity(evidence);
	let linksId = identity(gitLinks);
	let asksId = identity(requests);
	let stopsId = identity(controls);

	let mountSet: readonly WatchMount[] = mounts;
	/** The watched mount folders, by real path. */
	const mountWatchers = new Map<string, { folder: MountFolder; watcher: Watcher | null }>();
	let mountScan: MountsScan = emptyScan();

	const closeAll = (): void => {
		closed = true;
		top?.close();
		inner?.close();
		flows?.close();
		marks?.close();
		plans?.close();
		rounds?.close();
		ships?.close();
		lenses?.close();
		notes?.close();
		verdicts?.close();
		proofs?.close();
		links?.close();
		asks?.close();
		stops?.close();
		top = null;
		inner = null;
		flows = null;
		marks = null;
		plans = null;
		rounds = null;
		ships = null;
		lenses = null;
		notes = null;
		verdicts = null;
		proofs = null;
		links = null;
		asks = null;
		stops = null;
		for (const { watcher } of mountWatchers.values()) watcher?.close();
		mountWatchers.clear();
		routes.clear();
		deepRoutes.clear();
		rootWatcher?.close();
		rootWatcher = null;
	};
	const fail = (error: unknown): void => {
		if (closed) return;
		closeAll();
		onHint({ kind: "failed", message: error instanceof Error ? error.message : String(error) });
	};
	/** A watcher of its own on `path`; null when there is no folder there (or it failed, reported once the caller has it). */
	const own = (
		path: string,
		listener: (name: string | null) => void,
		deep: boolean,
	): Watcher | null => {
		try {
			const watcher = startWatch(
				path,
				(_type, name) => {
					if (!closed) listener(name);
				},
				deep,
			);
			watcher.on("error", fail);
			return watcher;
		} catch (error) {
			const code = errorCode(error);
			if (code === "ENOENT" || code === "ENOTDIR") return null;
			// Reported after the caller has its handle.
			queueMicrotask(() => fail(error));
			return null;
		}
	};

	// With `shared`: the one recursive watcher on the root, and the folders it stands in for, by their path relative to
	// the root (`/`-separated, "" for the root; case folded on Windows, whose names are): those watched by name, and
	// those watched with everything below.
	let rootWatcher: FSWatcher | null = null;
	let realRoot: string | null = null;
	const routes = new Map<string, Set<Route>>();
	const deepRoutes = new Set<Route>();

	/** An event from the root's watcher, given to each folder's listener as that folder's own watcher would. */
	const dispatch = (type: string, name: string | null): void => {
		if (closed) return;
		if (name === null) {
			// The system gave no name (an overflow on Windows): every folder hears it, as each watcher would.
			for (const route of [...deepRoutes, ...[...routes.values()].flatMap((set) => [...set])]) {
				route.listener(null);
			}
			return;
		}
		const parts = name.split(sep === "\\" ? /[\\/]/ : "/").filter((part) => part !== "");
		if (parts.length === 0) return;
		const full = fold(parts.join("/"));
		const named = routes.get(fold(parts.slice(0, -1).join("/")));
		const below = [...deepRoutes].filter(
			(route) => route.key === "" || full.startsWith(`${route.key}/`),
		);
		if (named === undefined && below.length === 0) return;
		// A folder's content changing changes its own write time on Windows, a `change` for the folder in its parent:
		// it says nothing the folder's own events don't, and taking it for the folder replaced would watch it again.
		const changedAt = join(root, ...parts);
		if (type === "change" && !leadsOut(changedAt) && isFolder(changedAt)) return;
		const last = parts.at(-1) ?? "";
		for (const route of [...(named ?? [])]) route.listener(last);
		for (const route of below) {
			const depthOf = route.key === "" ? 0 : route.key.split("/").length;
			route.listener(parts.slice(depthOf).join(sep));
		}
	};

	/**
	 * `path` watched through the root's watcher; null when there is no folder there, and "outside" when it isn't the
	 * folder at that place in the root's tree (a link leads elsewhere), which the root's watcher doesn't see.
	 */
	const routed = (
		path: string,
		listener: (name: string | null) => void,
		deep: boolean,
	): Watcher | null | "outside" => {
		if (!isFolder(path)) return null;
		const rel = relative(root, path);
		if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return "outside";
		realRoot ??= realOrNull(root);
		if (realRoot === null) return null;
		const real = realOrNull(path);
		if (real === null) return null;
		if (real !== (rel === "" ? realRoot : join(realRoot, rel))) return "outside";
		if (rootWatcher === null) {
			try {
				rootWatcher = startWatch(root, dispatch, true);
				rootWatcher.on("error", fail);
			} catch (error) {
				const code = errorCode(error);
				if (code === "ENOENT" || code === "ENOTDIR") return null;
				queueMicrotask(() => fail(error));
				return null;
			}
		}
		const key = fold(
			rel
				.split(sep)
				.filter((part) => part !== "")
				.join("/"),
		);
		const route: Route = { key, listener: (name) => listener(name) };
		if (deep) deepRoutes.add(route);
		else {
			const set = routes.get(key) ?? new Set<Route>();
			set.add(route);
			routes.set(key, set);
		}
		return {
			close: () => {
				if (deep) deepRoutes.delete(route);
				else {
					const set = routes.get(key);
					set?.delete(route);
					if (set?.size === 0) routes.delete(key);
				}
			},
		};
	};

	const open = (
		path: string,
		listener: (name: string | null) => void,
		deep = false,
	): Watcher | null => {
		if (leadsOut(path)) return null;
		if (shared) {
			const watcher = routed(path, listener, deep);
			if (watcher !== "outside") return watcher;
		}
		return own(path, listener, deep);
	};

	const armIssues = (): void => {
		inner?.close();
		inner = open(issues, (name) => {
			if (name === null) onHint({ kind: "all", reason: "unnamed" });
			else if (!name.startsWith(".") && name.endsWith(".md")) {
				onHint({ kind: "names", names: [name] });
			}
		});
	};

	const armWorkflows = (): void => {
		flows?.close();
		flows = open(workflows, (name) => {
			if (name === null || (!name.startsWith(".") && name.endsWith(".md"))) {
				onHint({ kind: "names", names: [] });
			}
		});
	};

	const armMilestones = (): void => {
		marks?.close();
		marks = open(milestones, (name) => {
			if (name === null || (!name.startsWith(".") && name.endsWith(".md"))) {
				onHint({ kind: "names", names: [] });
			}
		});
	};

	// An epic file (ADR 0031) is the project's own, as a milestone file is.
	const armEpics = (): void => {
		plans?.close();
		plans = open(epics, (name) => {
			if (name === null || (!name.startsWith(".") && name.endsWith(".md"))) {
				onHint({ kind: "names", names: [] });
			}
		});
	};

	// A cycle file (ADR 0031) likewise.
	const armCycles = (): void => {
		rounds?.close();
		rounds = open(cycles, (name) => {
			if (name === null || (!name.startsWith(".") && name.endsWith(".md"))) {
				onHint({ kind: "names", names: [] });
			}
		});
	};

	// A release file (ADR 0031) is the project's own, as an epic file is.
	const armReleases = (): void => {
		ships?.close();
		ships = open(releases, (name) => {
			if (name === null || (!name.startsWith(".") && name.endsWith(".md"))) {
				onHint({ kind: "names", names: [] });
			}
		});
	};

	// A saved view file (ADR 0031) is the project's own, as a release file is.
	const armViews = (): void => {
		lenses?.close();
		lenses = open(views, (name) => {
			if (name === null || (!name.startsWith(".") && name.endsWith(".md"))) {
				onHint({ kind: "names", names: [] });
			}
		});
	};

	const armComments = (): void => {
		notes?.close();
		notes = open(comments, (name) => {
			if (name === null) onHint({ kind: "names", names: [COMMENTS_SCOPE] });
			else if (!name.startsWith(".") && name.endsWith(".md")) {
				onHint({ kind: "names", names: [`${COMMENTS_SCOPE}${name}`] });
			}
		});
	};

	const armReviews = (): void => {
		verdicts?.close();
		verdicts = open(reviews, (name) => {
			if (name === null) onHint({ kind: "names", names: [REVIEWS_SCOPE] });
			else if (!name.startsWith(".") && name.endsWith(".md")) {
				onHint({ kind: "names", names: [`${REVIEWS_SCOPE}${name}`] });
			}
		});
	};

	const armEvidence = (): void => {
		proofs?.close();
		proofs = open(evidence, (name) => {
			if (name === null) onHint({ kind: "names", names: [EVIDENCE_SCOPE] });
			else if (!name.startsWith(".") && name.endsWith(".md")) {
				onHint({ kind: "names", names: [`${EVIDENCE_SCOPE}${name}`] });
			}
		});
	};

	const armGitLinks = (): void => {
		links?.close();
		links = open(gitLinks, (name) => {
			if (name === null) onHint({ kind: "names", names: [GIT_LINKS_SCOPE] });
			else if (!name.startsWith(".") && name.endsWith(".md")) {
				onHint({ kind: "names", names: [`${GIT_LINKS_SCOPE}${name}`] });
			}
		});
	};

	const armRequests = (): void => {
		asks?.close();
		asks = open(requests, (name) => {
			if (name === null) onHint({ kind: "names", names: [REQUESTS_SCOPE] });
			else if (!name.startsWith(".") && name.endsWith(".md")) {
				onHint({ kind: "names", names: [`${REQUESTS_SCOPE}${name}`] });
			}
		});
	};

	const armControls = (): void => {
		stops?.close();
		stops = open(controls, (name) => {
			if (name === null) onHint({ kind: "names", names: [CONTROLS_SCOPE] });
			else if (!name.startsWith(".") && name.endsWith(".md")) {
				onHint({ kind: "names", names: [`${CONTROLS_SCOPE}${name}`] });
			}
		});
	};

	top = open(shipfr, (name) => {
		if (name === null) {
			onHint({ kind: "all", reason: "unnamed" });
		} else if (name === "issues") {
			// Always watched again: a folder removed and made again at once can get the same inode back (Linux).
			innerId = identity(issues);
			armIssues();
			onHint({ kind: "all", reason: "issues_folder" });
		} else if (name === "workflows") {
			flowsId = identity(workflows);
			armWorkflows();
			onHint({ kind: "names", names: [] });
		} else if (name === "milestones") {
			marksId = identity(milestones);
			armMilestones();
			onHint({ kind: "names", names: [] });
		} else if (name === "epics") {
			plansId = identity(epics);
			armEpics();
			onHint({ kind: "names", names: [] });
		} else if (name === "cycles") {
			roundsId = identity(cycles);
			armCycles();
			onHint({ kind: "names", names: [] });
		} else if (name === "releases") {
			shipsId = identity(releases);
			armReleases();
			onHint({ kind: "names", names: [] });
		} else if (name === "views") {
			lensesId = identity(views);
			armViews();
			onHint({ kind: "names", names: [] });
		} else if (name === "comments") {
			notesId = identity(comments);
			armComments();
			onHint({ kind: "names", names: [COMMENTS_SCOPE] });
		} else if (name === "reviews") {
			verdictsId = identity(reviews);
			armReviews();
			onHint({ kind: "names", names: [REVIEWS_SCOPE] });
		} else if (name === "evidence") {
			proofsId = identity(evidence);
			armEvidence();
			onHint({ kind: "names", names: [EVIDENCE_SCOPE] });
		} else if (name === "git-links") {
			linksId = identity(gitLinks);
			armGitLinks();
			onHint({ kind: "names", names: [GIT_LINKS_SCOPE] });
		} else if (name === "requests") {
			asksId = identity(requests);
			armRequests();
			onHint({ kind: "names", names: [REQUESTS_SCOPE] });
		} else if (name === "controls") {
			stopsId = identity(controls);
			armControls();
			onHint({ kind: "names", names: [CONTROLS_SCOPE] });
		} else if (name === "project.md") {
			onHint({ kind: "names", names: [] });
		}
	});
	if (top === null) topId = null;
	armIssues();
	if (inner === null) innerId = null;
	armWorkflows();
	if (flows === null) flowsId = null;
	armMilestones();
	if (marks === null) marksId = null;
	armEpics();
	if (plans === null) plansId = null;
	armCycles();
	if (rounds === null) roundsId = null;
	armReleases();
	if (ships === null) shipsId = null;
	armViews();
	if (lenses === null) lensesId = null;
	armComments();
	if (notes === null) notesId = null;
	armReviews();
	if (verdicts === null) verdictsId = null;
	armEvidence();
	if (proofs === null) proofsId = null;
	armGitLinks();
	if (links === null) linksId = null;
	armRequests();
	if (asks === null) asksId = null;
	armControls();
	if (stops === null) stopsId = null;

	/** A watched mount folder reported `name`: a document to look at, or a folder that came or went. */
	const onMountEvent = (folder: MountFolder, name: string | null): void => {
		if (name === null) {
			onHint({ kind: "documents", paths: "all", reason: "unnamed" });
			return;
		}
		// A recursive watcher names a path below its folder (`a/b.md`); one folder's watcher, a name in it.
		const listed = name.normalize("NFC").split(sep).join("/");
		const path = folder.prefix === "" ? listed : `${folder.prefix}/${listed}`;
		if (folder.only !== null) {
			if (folder.only.has(listed)) onHint({ kind: "documents", paths: [path], unwatched: [] });
			return;
		}
		const rel = folder.rel === "" ? listed : `${folder.rel}/${listed}`;
		// An excluded folder excludes everything under it, so this drops any event below one (ADR 0010).
		if (folder.filter.excluded(rel)) return;
		let entry: ReturnType<typeof lstatSync> | null = null;
		try {
			const at = join(folder.location, name);
			entry = leadsOut(dirname(at)) ? null : lstatSync(at);
		} catch {
			entry = null;
		}
		const wasFolder = mountScan.prefixes.has(path);
		if (entry?.isDirectory() || entry?.isSymbolicLink() || (entry === null && wasFolder)) {
			if (folder.deep) {
				// The recursive watcher already covers what is below; a folder renamed or removed moves its documents
				// with no event for each.
				onHint({ kind: "documents", paths: "all", reason: "unnamed" });
				return;
			}
			follow(scanNow());
			onHint({ kind: "documents", paths: "all", reason: "folders" });
		} else if (folder.filter.wanted(basename(listed))) {
			onHint({ kind: "documents", paths: [path], unwatched: [] });
		}
	};

	/** Makes the watched mount folders the scan's: opens the new ones, closes the gone ones. */
	const follow = (scan: MountsScan): void => {
		mountScan = scan;
		if (closed) return;
		const wanted = new Map(scan.watched.map((folder) => [folder.real, folder]));
		for (const [real, { watcher }] of mountWatchers) {
			if (wanted.has(real)) continue;
			watcher?.close();
			mountWatchers.delete(real);
		}
		for (const [real, folder] of wanted) {
			const had = mountWatchers.get(real);
			if (had !== undefined && sameFolder(had.folder, folder)) {
				// The same folder: only its filter may be new (the mounts were read again).
				had.folder = folder;
				continue;
			}
			had?.watcher?.close();
			const entry: { folder: MountFolder; watcher: Watcher | null } = { folder, watcher: null };
			mountWatchers.set(real, entry);
			entry.watcher = open(
				folder.location,
				(name) => onMountEvent(entry.folder, name),
				folder.deep,
			);
		}
	};

	follow(scanNow());
	// Taken after every watcher started: a change made from here on gives an event or is found by a check.
	let snapshot = statFiles(
		leadsOut,
		shipfr,
		issues,
		workflows,
		milestones,
		epics,
		cycles,
		releases,
		views,
		comments,
		reviews,
		evidence,
		gitLinks,
		requests,
		controls,
	);
	let documents = mountScan.files;

	return {
		current: () =>
			!closed &&
			identity(shipfr) === topId &&
			identity(issues) === innerId &&
			identity(workflows) === flowsId &&
			identity(milestones) === marksId &&
			identity(epics) === plansId &&
			identity(cycles) === roundsId &&
			identity(releases) === shipsId &&
			identity(views) === lensesId &&
			identity(comments) === notesId &&
			identity(reviews) === verdictsId &&
			identity(evidence) === proofsId &&
			identity(gitLinks) === linksId &&
			identity(requests) === asksId &&
			identity(controls) === stopsId &&
			(topId === null) === (top === null) &&
			(innerId === null) === (inner === null) &&
			(flowsId === null) === (flows === null) &&
			(marksId === null) === (marks === null) &&
			(plansId === null) === (plans === null) &&
			(roundsId === null) === (rounds === null) &&
			(shipsId === null) === (ships === null) &&
			(lensesId === null) === (lenses === null) &&
			(notesId === null) === (notes === null) &&
			(verdictsId === null) === (verdicts === null) &&
			(proofsId === null) === (proofs === null) &&
			(linksId === null) === (links === null) &&
			(asksId === null) === (asks === null) &&
			(stopsId === null) === (stops === null),
		check: () => {
			if (closed) return null;
			const now = statFiles(
				leadsOut,
				shipfr,
				issues,
				workflows,
				milestones,
				epics,
				cycles,
				releases,
				views,
				comments,
				reviews,
				evidence,
				gitLinks,
				requests,
				controls,
			);
			const before = snapshot;
			snapshot = now;
			if (now.folder !== before.folder) {
				return { kind: "all", reason: "issues_folder", ...changed([now.folder ?? ""]) };
			}
			const names: string[] = [];
			const keys: string[] = [];
			for (const [name, key] of now.files) {
				if (before.files.get(name) === key) continue;
				names.push(name);
				keys.push(key);
			}
			for (const name of before.files.keys()) if (!now.files.has(name)) names.push(name);
			if (now.comments !== before.comments) names.push(COMMENTS_SCOPE);
			if (now.reviews !== before.reviews) names.push(REVIEWS_SCOPE);
			if (now.evidence !== before.evidence) names.push(EVIDENCE_SCOPE);
			if (now.gitLinks !== before.gitLinks) names.push(GIT_LINKS_SCOPE);
			if (now.requests !== before.requests) names.push(REQUESTS_SCOPE);
			if (now.controls !== before.controls) names.push(CONTROLS_SCOPE);
			if (names.length > 0) return { kind: "names", names, ...changed(keys) };
			if (now.descriptor === before.descriptor) return null;
			const was = new Set(before.descriptor.split("\n"));
			const own = now.descriptor.split("\n").filter((line) => !was.has(line));
			return { kind: "names", names: [], ...changed(own) };
		},
		checkDocuments: () => {
			if (closed) return null;
			const scan = scanNow();
			const before = documents;
			documents = scan.files;
			if (scan.signature !== mountScan.signature) {
				follow(scan);
				return { kind: "documents", paths: "all", reason: "folders" };
			}
			mountScan = scan;
			const paths: string[] = [];
			for (const [path, stamp] of scan.files) if (before.get(path) !== stamp) paths.push(path);
			for (const path of before.keys()) if (!scan.files.has(path)) paths.push(path);
			if (paths.length === 0) return null;
			const unwatched = paths.filter((path) => scan.unwatched.has(folderOf(path)));
			const stamps = paths.flatMap((path) => scan.files.get(path) ?? []);
			return { kind: "documents", paths, unwatched, ...changed(stamps) };
		},
		mounts: (next) => {
			if (closed) return;
			mountSet = next;
			const scan = scanNow();
			follow(scan);
			documents = scan.files;
		},
		folders: () =>
			recursive
				? { total: mountScan.total, watched: mountScan.total }
				: { total: mountScan.total, watched: mountWatchers.size },
		close: closeAll,
	};
}

/** Whether a path of the project goes through a link out of it. */
type LeadsOut = (path: string) => boolean;

/** What closes a folder's watch: its own watcher, or its place among the shared watcher's routes. */
interface Watcher {
	close(): void;
}

/** A folder the shared watcher stands in for: its path relative to the root, and its listener. */
interface Route {
	readonly key: string;
	readonly listener: (name: string | null) => void;
}

/** A route's key as it is compared: Windows' names are told apart without their case. */
function fold(key: string): string {
	return sep === "\\" ? key.toLowerCase() : key;
}

function isFolder(path: string): boolean {
	try {
		return statSync(path).isDirectory();
	} catch {
		return false;
	}
}

/** A mount folder to watch: where it is, its path relative to the project root and to its mount, and its filter. */
interface MountFolder {
	readonly location: string;
	readonly real: string;
	/** Relative to the project root, `/`-separated, NFC; "" for the root itself. */
	readonly prefix: string;
	/** Relative to its mount; "" for the mount's own folder. */
	readonly rel: string;
	readonly filter: WatchMount["filter"];
	/** For the folder of a file mount: the only names reported. Null: every name the filter wants. */
	readonly only: ReadonlySet<string> | null;
	/** Watched recursively: the folder of a folder mount, on macOS. */
	readonly deep: boolean;
	/** Its device, inode and birth time when scanned: a folder made again at the same path is watched again. */
	readonly id: string | null;
}

/** What the mounts hold now: their documents' stamps, the folders to watch and the rest, and one string for both. */
interface MountsScan {
	readonly files: ReadonlyMap<string, string>;
	readonly watched: readonly MountFolder[];
	/** The project-relative paths of the folders beyond the cap. */
	readonly unwatched: ReadonlySet<string>;
	/** The project-relative paths of every folder walked. */
	readonly prefixes: ReadonlySet<string>;
	readonly total: number;
	/** Each mount's state and each folder's path and identity: when it changes, the watchers follow. */
	readonly signature: string;
}

function emptyScan(): MountsScan {
	return {
		files: new Map(),
		watched: [],
		unwatched: new Set(),
		prefixes: new Set(),
		total: 0,
		signature: "",
	};
}

/**
 * Walks every mount with its own filter (the walk `doc list` makes) and gathers the documents' stamps and the folders
 * to watch: with `recursive`, each folder mount's own folder; otherwise each real folder once, the shallowest `cap` of
 * them watched.
 */
function scanMounts(
	root: string,
	mounts: readonly WatchMount[],
	cap: number,
	recursive: boolean,
	rules: LinkRules,
): MountsScan {
	const deep = new Map<string, MountFolder>();
	const folderPrefixes = new Set<string>();
	const files = new Map<string, string>();
	const byReal = new Map<string, MountFolder>();
	const signature: string[] = [];
	for (const mount of mounts) {
		const scan = scanMount(root, mount.path, mount.filter, rules);
		if (scan.kind !== "listed") {
			signature.push(`${mount.path}:${scan.kind}`);
			continue;
		}
		signature.push(`${mount.path}:${scan.mount}`);
		for (const entry of scan.entries) {
			if (entry.kind === "file" && !files.has(entry.file.path)) {
				files.set(entry.file.path, entry.file.stamp);
			}
		}
		if (scan.mount === "file") {
			const location = dirname(scan.location);
			const real = nativeRealOrNull(location);
			if (real === null) continue;
			const name = basename(mount.path);
			const had = byReal.get(real);
			if (had === undefined) {
				const slash = mount.path.lastIndexOf("/");
				const prefix = slash < 0 ? "" : mount.path.slice(0, slash);
				byReal.set(real, {
					location,
					real,
					prefix,
					rel: "",
					filter: mount.filter,
					only: new Set([name]),
					deep: false,
					id: identityOf(location),
				});
			} else if (had.only !== null) {
				byReal.set(real, { ...had, only: new Set([...had.only, name]) });
			}
			continue;
		}
		const prefixOf = (rel: string): string =>
			mount.path === "." ? rel : rel === "" ? mount.path : `${mount.path}/${rel}`;
		if (recursive) {
			for (const folder of scan.folders) folderPrefixes.add(prefixOf(folder.rel));
			const top = scan.folders.find((folder) => folder.rel === "");
			if (top !== undefined && !deep.has(top.real)) {
				deep.set(top.real, {
					location: top.location,
					real: top.real,
					prefix: prefixOf(""),
					rel: "",
					filter: mount.filter,
					only: null,
					deep: true,
					id: identityOf(top.location),
				});
			}
			continue;
		}
		for (const folder of scan.folders) {
			const prefix = prefixOf(folder.rel);
			const had = byReal.get(folder.real);
			// A folder that a file mount watches for one name is watched for every name of this mount.
			if (had !== undefined && had.only === null) continue;
			byReal.set(folder.real, {
				location: folder.location,
				real: folder.real,
				prefix,
				rel: folder.rel,
				filter: mount.filter,
				only: null,
				deep: false,
				id: identityOf(folder.location),
			});
		}
	}
	if (recursive) {
		// One watcher per folder mount, and the folders of file mounts; every folder is covered, so nothing is capped.
		const watched = [...deep.values(), ...[...byReal.values()].filter((f) => !deep.has(f.real))];
		for (const folder of watched) signature.push(`${folder.prefix}=${folder.id ?? "-"}`);
		for (const folder of byReal.values()) folderPrefixes.add(folder.prefix);
		return {
			files,
			watched,
			unwatched: new Set(),
			prefixes: folderPrefixes,
			total: folderPrefixes.size,
			signature: signature.join("\n"),
		};
	}
	const all = [...byReal.values()].sort(
		(a, b) =>
			depth(a.prefix) - depth(b.prefix) || (a.prefix < b.prefix ? -1 : a.prefix > b.prefix ? 1 : 0),
	);
	for (const folder of all) signature.push(`${folder.prefix}=${folder.id ?? "-"}`);
	return {
		files,
		watched: all.slice(0, cap),
		unwatched: new Set(all.slice(cap).map((folder) => folder.prefix)),
		prefixes: new Set(all.map((folder) => folder.prefix)),
		total: all.length,
		signature: signature.join("\n"),
	};
}

function sameFolder(a: MountFolder, b: MountFolder): boolean {
	const names = (set: ReadonlySet<string> | null): string =>
		set === null ? "*" : [...set].sort().join("/");
	return (
		a.location === b.location &&
		a.prefix === b.prefix &&
		a.rel === b.rel &&
		a.deep === b.deep &&
		a.id === b.id &&
		names(a.only) === names(b.only)
	);
}

/** The folder of a project-relative path ("" at the root). */
function folderOf(path: string): string {
	const slash = path.lastIndexOf("/");
	return slash < 0 ? "" : path.slice(0, slash);
}

function depth(prefix: string): number {
	return prefix === "" ? 0 : prefix.split("/").length;
}

/**
 * The JavaScript realpath, which keeps the case and the short names it is given: `routed` compares a folder's real path
 * with the root's joined with the folder's own spelling, so both sides need it.
 */
function realOrNull(path: string): string | null {
	try {
		return realpathSync(path);
	} catch {
		return null;
	}
}

/** The system's own realpath, as `scanMount` gives its folders, so a folder of a file mount keys the same (SHIP-364.3). */
function nativeRealOrNull(path: string): string | null {
	try {
		return realpathSync.native(path);
	} catch {
		return null;
	}
}

/**
 * What `check()` compares: the project's own files' stats (the descriptor's, the workflow files' and the milestone
 * files', as one string), each issue file's, each comment file's (`comments/<name>`), each review file's
 * (`reviews/<name>`), each evidence file's (`evidence/<name>`), each Git link file's (`git-links/<name>`) and each
 * request or resolution file's (`requests/<name>`), each control or acknowledgement file's (`controls/<name>`), and
 * those folders' identities.
 */
interface FileStats {
	readonly descriptor: string;
	readonly folder: string | null;
	readonly comments: string | null;
	readonly reviews: string | null;
	readonly evidence: string | null;
	readonly gitLinks: string | null;
	readonly requests: string | null;
	readonly controls: string | null;
	readonly files: ReadonlyMap<string, string>;
}

/**
 * The stats of `.shipfr/project.md`, of each `.shipfr/workflows/`, `.shipfr/milestones/`, `.shipfr/issues/` and
 * `.shipfr/comments/`, `.shipfr/reviews/`, `.shipfr/evidence/`, `.shipfr/git-links/` and `.shipfr/requests/` entry the watcher would report
 * (not a dot-file, ending in `.md`), with `lstat`, so nothing is opened or followed. The change time is in the key because no tool
 * can set it: an edit that keeps the size and the modification time is still seen, once the clock that stamps it has
 * moved a tick past the last check. About 10 µs a file on a laptop
 * when run every few seconds.
 */
function statFiles(
	leadsOut: LeadsOut,
	shipfr: string,
	issues: string,
	workflows: string,
	milestones: string,
	epics: string,
	cycles: string,
	releases: string,
	views: string,
	comments: string,
	reviews: string,
	evidence: string,
	gitLinks: string,
	requests: string,
	controls: string,
): FileStats {
	const identity = (path: string): string | null => (leadsOut(path) ? null : identityOf(path));
	const statFolder = (path: string): Map<string, string> =>
		leadsOut(path) ? new Map() : statNames(path);
	const folder = identity(issues);
	const files = folder === null ? new Map<string, string>() : statFolder(issues);
	const notes = identity(comments);
	if (notes !== null) {
		for (const [name, key] of statFolder(comments)) files.set(`${COMMENTS_SCOPE}${name}`, key);
	}
	const verdicts = identity(reviews);
	if (verdicts !== null) {
		for (const [name, key] of statFolder(reviews)) files.set(`${REVIEWS_SCOPE}${name}`, key);
	}
	const proofs = identity(evidence);
	if (proofs !== null) {
		for (const [name, key] of statFolder(evidence)) files.set(`${EVIDENCE_SCOPE}${name}`, key);
	}
	const links = identity(gitLinks);
	if (links !== null) {
		for (const [name, key] of statFolder(gitLinks)) files.set(`${GIT_LINKS_SCOPE}${name}`, key);
	}
	const asks = identity(requests);
	if (asks !== null) {
		for (const [name, key] of statFolder(requests)) files.set(`${REQUESTS_SCOPE}${name}`, key);
	}
	const stops = identity(controls);
	if (stops !== null) {
		for (const [name, key] of statFolder(controls)) files.set(`${CONTROLS_SCOPE}${name}`, key);
	}
	const descriptor = leadsOut(shipfr) ? null : statKey(join(shipfr, "project.md"));
	const own = [`project.md=${descriptor ?? "-"}`];
	for (const [name, key] of statFolder(workflows)) own.push(`workflows/${name}=${key}`);
	for (const [name, key] of statFolder(milestones)) own.push(`milestones/${name}=${key}`);
	for (const [name, key] of statFolder(epics)) own.push(`epics/${name}=${key}`);
	for (const [name, key] of statFolder(cycles)) own.push(`cycles/${name}=${key}`);
	for (const [name, key] of statFolder(releases)) own.push(`releases/${name}=${key}`);
	for (const [name, key] of statFolder(views)) own.push(`views/${name}=${key}`);
	return {
		descriptor: own.join("\n"),
		folder,
		comments: notes,
		reviews: verdicts,
		evidence: proofs,
		gitLinks: links,
		requests: asks,
		controls: stops,
		files,
	};
}

/**
 * The newest time among stat keys and stamps whose last field is a time (a file's change time, or a folder's birth
 * time), as `{ changedAt }` in ms since the epoch; nothing when none tells one. Keys in ns (bigint stats) are told
 * from ms ones by their length.
 */
function changed(keys: readonly string[]): { changedAt?: number } {
	let newest: number | undefined;
	for (const key of keys) {
		const last = key.slice(key.lastIndexOf(":") + 1);
		const ms = /^\d{16,}$/.test(last) ? Number(BigInt(last) / 1_000_000n) : Number(last);
		if (Number.isFinite(ms) && ms > 0 && (newest === undefined || ms > newest)) newest = ms;
	}
	return newest === undefined ? {} : { changedAt: newest };
}

/** The stats of the folder's entries the watcher would report, by name; none when it can't be read. */
function statNames(path: string): Map<string, string> {
	const files = new Map<string, string>();
	let names: string[] = [];
	try {
		names = readdirSync(path);
	} catch {
		// Missing or unreadable now: every name looks gone, so the reconcile looks and reports what it finds.
	}
	for (const name of names.sort()) {
		if (name.startsWith(".") || !name.endsWith(".md")) continue;
		const key = statKey(join(path, name));
		if (key !== null) files.set(name, key);
	}
	return files;
}

function statKey(path: string): string | null {
	try {
		const stats = lstatSync(path, { bigint: true });
		return `${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`;
	} catch {
		return null;
	}
}

/**
 * A folder's device, inode and birth time (0 where the filesystem keeps none), or null when there is no folder at
 * `path`. The birth time tells apart a folder made again with the inode of the one removed.
 */
function identityOf(path: string): string | null {
	try {
		const stats = statSync(path);
		return stats.isDirectory() ? `${stats.dev}:${stats.ino}:${stats.birthtimeMs}` : null;
	} catch {
		return null;
	}
}
