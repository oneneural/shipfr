import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, rmdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, rmdir } from "node:fs/promises";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import { quotedWord } from "@shipfr/core";

// The data folder's privacy on Windows (ADR 0036, call 9). POSIX modes mean nothing there (`chmod` only sets
// read-only), so when ShipFR creates the data folder it sets the folder's ACL with `icacls`: the user, SYSTEM and
// Administrators, full control, inherited by everything inside, and nothing inherited from the parent. `doctor` reads
// the ACL back. Both name accounts by SID: `icacls`' own display of names is in the system's language.

/** SYSTEM's SID. */
export const SYSTEM_SID = "S-1-5-18";
/** The local Administrators group's SID. */
export const ADMINISTRATORS_SID = "S-1-5-32-544";
/** CREATOR OWNER: stands for whoever creates a file inside, so on an inherit-only entry it lets in no one else. */
const CREATOR_OWNER_SID = "S-1-3-0";

/** The well-known SIDs SDDL writes as two letters (the ones a folder's ACL is likely to hold). */
const SDDL_ALIASES: ReadonlyMap<string, string> = new Map([
	["SY", SYSTEM_SID],
	["BA", ADMINISTRATORS_SID],
	["CO", CREATOR_OWNER_SID],
	["CG", "S-1-3-1"],
	["OW", "S-1-3-4"],
	["WD", "S-1-1-0"],
	["AU", "S-1-5-11"],
	["BU", "S-1-5-32-545"],
	["BG", "S-1-5-32-546"],
	["PU", "S-1-5-32-547"],
	["IU", "S-1-5-4"],
	["NU", "S-1-5-2"],
	["SU", "S-1-5-6"],
	["AN", "S-1-5-7"],
	["LS", "S-1-5-19"],
	["NS", "S-1-5-20"],
	["AC", "S-1-15-2-1"],
	["RD", "S-1-5-32-555"],
]);

/**
 * The SDDL aliases for a domain's own accounts and groups, by their relative ID: `LA` is the domain's (for a local
 * account, the machine's) built-in Administrator, `<domain>-500`. SDDL writes these SIDs as their alias, so `icacls`
 * names the built-in Administrator (a CI runner's user) `LA`, never by SID. `SA`, `EA`, `EK` and `RO` belong to the
 * forest's root domain, the same as the user's on a machine or in a single domain.
 */
const SDDL_DOMAIN_ALIASES: ReadonlyMap<string, number> = new Map([
	["RO", 498],
	["LA", 500],
	["LG", 501],
	["DA", 512],
	["DU", 513],
	["DG", 514],
	["DC", 515],
	["DD", 516],
	["CA", 517],
	["SA", 518],
	["EA", 519],
	["PA", 520],
	["CN", 522],
	["AP", 525],
	["KA", 526],
	["EK", 527],
	["RS", 553],
]);

/** The SID an SDDL account names: an alias, one relative to the user's domain, or the SID itself, upper case. */
function sddlSid(account: string, userSid: string): string {
	const name = account.toUpperCase();
	const fixed = SDDL_ALIASES.get(name);
	if (fixed !== undefined) return fixed;
	const rid = SDDL_DOMAIN_ALIASES.get(name);
	const domain = /^(S-1-5-21-\d+-\d+-\d+)-\d+$/i.exec(userSid)?.[1];
	return rid === undefined || domain === undefined ? name : `${domain.toUpperCase()}-${rid}`;
}

/** What a folder's ACL lets in: only the user, SYSTEM and Administrators, or others too (their SIDs). */
export type FolderAcl =
	| { readonly kind: "private" }
	| { readonly kind: "open"; readonly others: readonly string[] };

/**
 * Who a DACL in SDDL (`D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;S-1-5-21-…)`) lets in, beside the user `userSid`, SYSTEM and
 * Administrators. Every allow entry counts, inherited or not, since what matters is who can reach the folder or what
 * it will hold; an inherit-only CREATOR OWNER entry lets in no one else. Deny entries take nothing away from the
 * answer. A null DACL (`D:NO_ACCESS_CONTROL`) lets in everyone. Undefined when the text has no DACL.
 */
export function daclOf(sddl: string, userSid: string): FolderAcl | undefined {
	const start = sddl.indexOf("D:");
	if (start === -1) return undefined;
	// The DACL runs to the SACL (`S:`), if any: a SID's own `S-` never has a colon after it.
	const end = sddl.indexOf("S:", start);
	const dacl = sddl.slice(start + 2, end === -1 ? undefined : end);
	if (dacl.startsWith("NO_ACCESS_CONTROL")) return { kind: "open", others: ["S-1-1-0"] };
	const allowed = new Set([userSid.toUpperCase(), SYSTEM_SID, ADMINISTRATORS_SID]);
	const others = new Set<string>();
	for (const [, ace = ""] of dacl.matchAll(/\(([^()]*)\)/g)) {
		const [type = "", flags = "", , , , account = ""] = ace.split(";");
		// Allow entries only: A, and its object (OA) and callback (XA, ZA) forms.
		if (!["A", "OA", "XA", "ZA"].includes(type.toUpperCase())) continue;
		const sid = sddlSid(account, userSid);
		if (allowed.has(sid)) continue;
		if (sid === CREATOR_OWNER_SID && flags.toUpperCase().includes("IO")) continue;
		others.add(sid);
	}
	return others.size === 0 ? { kind: "private" } : { kind: "open", others: [...others] };
}

/** The SID in `whoami /user /fo csv /nh`'s line (`"host\bob","S-1-5-21-…"`); undefined when there is none. */
export function whoamiSid(text: string): string | undefined {
	return /"(S-1-[0-9-]+)"\s*$/m.exec(text)?.[1];
}

/** The SDDL in what `icacls <folder> /save <file>` wrote: the folder's name, then its descriptor, UTF-16 or UTF-8. */
export function savedSddl(bytes: Uint8Array): string | undefined {
	const utf16 = bytes.length >= 2 && (bytes[1] === 0 || (bytes[0] === 0xff && bytes[1] === 0xfe));
	const text = Buffer.from(bytes)
		.toString(utf16 ? "utf16le" : "utf8")
		.replace(/^\uFEFF/, "");
	return text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.find((line) => line.startsWith("D:") || /^[OG]:/.test(line));
}

/**
 * The arguments of `icacls` that make `folder` private to the user `userSid`, SYSTEM and Administrators. `/inheritance:r`
 * drops what the folder inherits and `/grant:r` replaces the three's own entries, but an explicit entry for anyone else
 * stays: `others` (the SIDs an `open` read found) are removed by name too (run 48689338509, where an explicit Users
 * entry outlived the fix). An alias SDDL couldn't resolve is no SID icacls takes, and is left out.
 */
export function protectArguments(
	folder: string,
	userSid: string,
	others: readonly string[] = [],
): string[] {
	const removed = others.filter((sid) => /^S-1-[0-9-]+$/i.test(sid)).map((sid) => `*${sid}`);
	return [
		folder,
		"/inheritance:r",
		...(removed.length === 0 ? [] : ["/remove:g", ...removed]),
		"/grant:r",
		`*${userSid}:(OI)(CI)F`,
		`*${SYSTEM_SID}:(OI)(CI)F`,
		`*${ADMINISTRATORS_SID}:(OI)(CI)F`,
	];
}

/** The command a person runs to make `folder` private, as `doctor`'s hint gives it. */
export function protectCommand(
	folder: string,
	userSid: string,
	others: readonly string[] = [],
): string {
	const [, ...rest] = protectArguments(folder, userSid, others);
	// Quoted as PowerShell, Windows' default shell, reads it: a folder holding `$` or a backtick single-quoted.
	return `icacls ${quotedWord(folder, "powershell")} ${rest.map((arg) => (arg.startsWith("*") ? `"${arg}"` : arg)).join(" ")}`;
}

/** How a Windows tool answered: its exit code (or the error's code) and its output. */
export interface AclRun {
	readonly code: number | string;
	readonly stdout: string;
	readonly stderr: string;
}

/** The two tools the ACL needs, run with these arguments. */
export interface AclTools {
	run(tool: "icacls" | "whoami", args: readonly string[]): Promise<AclRun>;
	runSync(tool: "icacls" | "whoami", args: readonly string[]): AclRun;
}

/** A folder's ACL as `doctor` reads it: what it lets in, with the user's SID, or why it couldn't be read. */
export type FolderAclRead =
	| (FolderAcl & { readonly user: string })
	| { readonly kind: "unreadable"; readonly cause: string };

/** Makes a folder ShipFR has just created private, and reads a folder's privacy back. */
export interface FolderGuard {
	/** Sets the folder's ACL on Windows; nothing elsewhere. Throws, saying why, when it can't. */
	protect(folder: string): Promise<void>;
	protectSync(folder: string): void;
	/** The folder's ACL on Windows; null where privacy is a POSIX mode. */
	read(folder: string): Promise<FolderAclRead | null>;
}

/** No ACL to set or read: macOS, Linux and every system with POSIX modes. */
export const noFolderGuard: FolderGuard = {
	protect: async () => undefined,
	protectSync: () => undefined,
	read: async () => null,
};

/** The guard of a Windows system that runs `tools`. The user's SID is asked once. */
export function windowsFolderGuard(tools: AclTools): FolderGuard {
	let sid: string | undefined;
	const sidFrom = (ran: AclRun): string => {
		const found = ran.code === 0 ? whoamiSid(ran.stdout) : undefined;
		if (found === undefined)
			throw new Error(`whoami didn't give this user's SID (${failure(ran)})`);
		sid = found;
		return found;
	};
	const userSid = async (): Promise<string> =>
		sid ?? sidFrom(await tools.run("whoami", ["/user", "/fo", "csv", "/nh"]));
	const userSidSync = (): string =>
		sid ?? sidFrom(tools.runSync("whoami", ["/user", "/fo", "csv", "/nh"]));
	const checked = (folder: string, ran: AclRun): void => {
		if (ran.code !== 0) throw new Error(`icacls couldn't make ${folder} private (${failure(ran)})`);
	};
	return {
		async protect(folder) {
			checked(folder, await tools.run("icacls", protectArguments(folder, await userSid())));
		},
		protectSync(folder) {
			checked(folder, tools.runSync("icacls", protectArguments(folder, userSidSync())));
		},
		async read(folder) {
			let user: string;
			try {
				user = await userSid();
			} catch (error) {
				return { kind: "unreadable", cause: (error as Error).message };
			}
			// `/save` writes the descriptor to a file, in a private temporary folder: nothing appears in the data folder.
			const temp = await mkdtemp(join(tmpdir(), "shipfr-acl-"));
			try {
				const file = join(temp, "acl");
				const ran = await tools.run("icacls", [folder, "/save", file]);
				if (ran.code !== 0) return { kind: "unreadable", cause: `icacls failed (${failure(ran)})` };
				const sddl = savedSddl(await readFile(file));
				const acl = sddl === undefined ? undefined : daclOf(sddl, user);
				if (acl === undefined) return { kind: "unreadable", cause: "icacls gave no access list" };
				return { ...acl, user };
			} catch (error) {
				return { kind: "unreadable", cause: (error as Error).message };
			} finally {
				await rm(temp, { recursive: true, force: true });
			}
		},
	};
}

/** An exit code and the first line of what a tool said. */
function failure(ran: AclRun): string {
	const said = `${ran.stderr}\n${ran.stdout}`
		.split(/\r?\n/)
		.map((line) => line.trim())
		.find((line) => line !== "");
	return said === undefined ? `exit ${ran.code}` : `exit ${ran.code}: ${said}`;
}

/** How long one `icacls` or `whoami` may take. */
const TOOL_TIMEOUT_MS = 10_000;

/** The two tools from the system folder `env` names. They run in this user's own temporary folder, not in a project's. */
function systemTools(env: Environment): AclTools {
	const options = () =>
		({ cwd: tmpdir(), timeout: TOOL_TIMEOUT_MS, windowsHide: true, encoding: "utf8" }) as const;
	return {
		run: (tool, args) =>
			new Promise((resolve) => {
				execFile(windowsTool(tool, env), args, options(), (error, stdout, stderr) => {
					const code = error === null ? 0 : ((error as { code?: number | string }).code ?? "error");
					resolve({ code, stdout, stderr });
				});
			}),
		runSync(tool, args) {
			try {
				return {
					code: 0,
					stdout: execFileSync(windowsTool(tool, env), args, options()),
					stderr: "",
				};
			} catch (error) {
				const { status, code, stdout, stderr } = error as {
					status?: number | null;
					code?: string;
					stdout?: string;
					stderr?: string;
				};
				return { code: status ?? code ?? "error", stdout: stdout ?? "", stderr: stderr ?? "" };
			}
		},
	};
}

/** An environment: this process's, or one a caller was given. */
type Environment = Readonly<Record<string, string | undefined>>;

/** This process's environment, read in the store here only: SystemRoot, on Windows. */
// biome-ignore lint/style/noProcessEnv: where Windows is, for this process's own guard and the tools it starts.
const processEnv: Environment = process.env;

/** Where Windows is (`%SystemRoot%`, else `%windir%`, else `C:\Windows`): its own tools are in `System32` there. */
export function windowsSystemRoot(env: Environment): string {
	return (
		[env.SystemRoot, env.windir].find((root) => root !== undefined && root !== "") ?? "C:\\Windows"
	);
}

/**
 * The full path of Windows' own tool `name` (`netstat`), in the system folder `env` names. ShipFR starts every such tool
 * by this path, never by name: a PATH may lack the system folder, and then the tool isn't found (SHIP-364.18), and a
 * PATH, or the folder a process starts in, may hold another program of the name first (SHIP-364.28).
 */
export function windowsTool(name: string, env: Environment = processEnv): string {
	return join(windowsSystemRoot(env), "System32", `${name}.exe`);
}

/** The guard for `os`: on Windows its own tools, from the system folder `env` names; elsewhere none. */
export function folderGuardFor(os: NodeJS.Platform, env: Environment = {}): FolderGuard {
	return os === "win32" ? windowsFolderGuard(systemTools(env)) : noFolderGuard;
}

/**
 * This process's guard: the system folder is the one this process's environment names, so every store's data folder is
 * made private alike without each caller passing it.
 */
export const nodeFolderGuard: FolderGuard = folderGuardFor(platform(), processEnv);

/**
 * Makes the data folder (and its parents), 0700, and, when this call created the data folder itself, makes it private
 * with `guard` (its ACL, on Windows). A folder that was already there is left as it is: `doctor` reports one others
 * can reach. When the ACL can't be set, the new folder, still empty, is removed and the error thrown, so the next
 * write tries again rather than writing into a folder others may read.
 */
export async function makeDataFolder(
	dataFolder: string,
	guard: FolderGuard = nodeFolderGuard,
): Promise<void> {
	if ((await mkdir(dataFolder, { recursive: true, mode: 0o700 })) === undefined) return;
	try {
		await guard.protect(dataFolder);
	} catch (error) {
		await rmdir(dataFolder).catch(() => undefined);
		throw error;
	}
}

/** `makeDataFolder` for the stores that open synchronously. */
export function makeDataFolderSync(dataFolder: string, guard: FolderGuard = nodeFolderGuard): void {
	if (mkdirSync(dataFolder, { recursive: true, mode: 0o700 }) === undefined) return;
	try {
		guard.protectSync(dataFolder);
	} catch (error) {
		try {
			rmdirSync(dataFolder);
		} catch {
			// Not empty, or gone: left for `doctor`.
		}
		throw error;
	}
}
