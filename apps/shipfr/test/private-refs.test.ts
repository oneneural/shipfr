import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { childEnv } from "../../../test/child-env.ts";
import { removeFolder } from "../../../test/temp.ts";
import { checkRepo, findPrivateRefs } from "../scripts/private-refs.ts";

// The examples here are made up: a public test of a check for private references must not hold any itself.

const script = fileURLToPath(new URL("../scripts/private-refs.ts", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));

const rules = (path: string, text: string): string[] =>
	findPrivateRefs(path, text).map((finding) => `${finding.rule} ${finding.match}`);

describe("findPrivateRefs", () => {
	it.each([
		["agent-name", "Claimed by acme-cl7.", "acme-cl7"],
		["agent-name", "2026-12-03 acme-cord-2: started.", "acme-cord-2"],
		["agent-name", 'assignee: "acme-cl"', "acme-cl"],
		["agent-name", "Reviewed by acme-rv5.", "acme-rv5"],
		["agent-name", "`acme-cx`", "acme-cx"],
		["home-path", "Run it from /Users/sam/code.", "/Users/sam"],
		["home-path", "`/home/sam/.config`", "/home/sam"],
		["home-path", "C:\\Users\\sam\\code", "C:\\Users\\sam"],
		["private-folder", "cd ~/Projects/acme", "~/Projects"],
		["private-folder", "cd $HOME/Projects", "$HOME/Projects"],
		["private-folder", "the worktree in scratchpad/2026-12-05-x/wt", "scratchpad/"],
		["org-repo", "cloned from github.com/oneneural/notes", "oneneural/notes"],
		["org-repo", "see oneneural/shipfr-notes", "oneneural/shipfr-notes"],
		["email", "Write to sam@acme.io.", "sam@acme.io"],
		["email", "or to sam@oneneural.ai", "sam@oneneural.ai"],
		["tracker-id", "Fixed in SHIP-12.", "SHIP-12"],
		["tracker-id", "As SHIP-302.9 says", "SHIP-302.9"],
		["tracker-id", "per decision-49", "decision-49"],
		["tracker-id", "Doc-7 proposes", "Doc-7"],
		["tracker-id", "in m-5", "m-5"],
		["tracker-id", "[the answers](../decisions/decision-49-answers.md)", "decision-49"],
		["role-word", "The founder accepted it.", "founder"],
		["role-word", "Coordinators tag releases.", "Coordinators"],
		["role-word", "an executor claims it", "executor"],
	])("flags %s in %j", (rule, text, match) => {
		expect(rules("docs/guide.md", text)).toEqual([`${rule} ${match}`]);
	});

	it.each([
		[
			"the product's example milestone and records",
			"`--milestone m-1`, `doc show decision-1`, doc-1, m-2",
		],
		["a series example in a file name", "`decision-3-x.md` counts, and `decision-42`"],
		["the documented example user", "/Users/dana/dev/atlas and /home/dana"],
		[
			"the Code of Conduct and security contacts and the public remote",
			"shipfr@oneneural.ai, security@oneneural.ai, git@github.com:oneneural/shipfr.git",
		],
		["example addresses", "dana@example.com, sam@acme.test"],
		[
			"the public repo",
			"github.com/oneneural/shipfr, oneneural/shipfr.git and oneneural/shipfr/issues",
		],
		["other projects' issue keys", "ATL-42 and WEB-7"],
		["the product's own home", "~/ShipFR/atlas and ~/dev/shipfr-wt"],
		[
			"words that only contain a pattern",
			"team-1, item-2, a docs-1 folder, cl-1, `--no-cl`, executors_x",
		],
		["an in-page anchor", "[answers](#the-answers-decision-48)"],
		["a package version", "vitest@5.1.2 and shipfr@0.11.0-pre.4"],
	])("passes %s", (_, text) => {
		expect(rules("docs/guide.md", text)).toEqual([]);
	});

	it("allows tracker IDs and role words in the ADRs, which explain them, but nothing else", () => {
		const text = "SHIP-12, decision-49 and the founder; acme-cl7 in /Users/sam";
		expect(rules("docs/adr/0001-file-format-v1.md", text)).toEqual([
			"agent-name acme-cl7",
			"home-path /Users/sam",
		]);
		expect(rules("docs/adr-notes.md", "SHIP-12")).toEqual(["tracker-id SHIP-12"]);
	});

	it("allows only the agent names the ADRs' pinned examples keep, and only in the ADRs", () => {
		// The examples are compared byte for byte with the markdown package's fixtures, which still use these names.
		const pinned = 'assignee: "ship-cl", ship-cl5, ship-cx and ship-cord-4';
		expect(rules("docs/adr/0017-x.md", pinned)).toEqual([]);
		expect(rules("docs/adr/0017-x.md", "ship-cl6 and acme-cl")).toEqual([
			"agent-name ship-cl6",
			"agent-name acme-cl",
		]);
		expect(rules("docs/guide.md", pinned)).toEqual([
			"agent-name ship-cl",
			"agent-name ship-cl5",
			"agent-name ship-cx",
			"agent-name ship-cord-4",
		]);
	});

	it("flags only agent names in source files, whose comments cite the tracker", () => {
		const text = "// SHIP-12, decision-49: the founder's sam@acme.io, such as acme-cl or agent-1";
		expect(rules("packages/core/src/agents.ts", text)).toEqual(["agent-name acme-cl"]);
		expect(rules("apps/site/src/pages/index.astro", text)).toEqual(["agent-name acme-cl"]);
		expect(rules("apps/site/src/content/docs/a.mdx", "SHIP-12")).toEqual(["tracker-id SHIP-12"]);
	});

	it("names the line and column of each finding", () => {
		expect(findPrivateRefs("README.md", "# Title\n\nAsk acme-cl7 or sam@acme.io\n")).toEqual([
			{ file: "README.md", line: 3, column: 5, rule: "agent-name", match: "acme-cl7" },
			{ file: "README.md", line: 3, column: 17, rule: "email", match: "sam@acme.io" },
		]);
	});
});

describe("the private-refs script", () => {
	let folder: string | undefined;
	afterEach(async () => {
		if (folder) await removeFolder(folder);
		folder = undefined;
	});

	/** A new Git repository holding these files, some only in the working tree. */
	function gitRepo(files: Record<string, string>, staged: readonly string[] = []): string {
		folder = mkdtempSync(join(tmpdir(), "shipfr-private-refs-"));
		const env = { PATH: process.env.PATH, HOME: folder, GIT_CONFIG_NOSYSTEM: "1" };
		const git = (...args: string[]) => {
			const run = spawnSync("git", args, { cwd: folder, env, encoding: "utf8" });
			if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
		};
		git("init", "-q");
		for (const [path, text] of Object.entries(files)) {
			mkdirSync(dirname(join(folder, path)), { recursive: true });
			writeFileSync(join(folder, path), text);
		}
		if (staged.length > 0) git("add", ...staged);
		return folder;
	}

	const run = (root: string) =>
		spawnSync(process.execPath, [script, root], {
			encoding: "utf8",
			env: childEnv({ PATH: process.env.PATH }),
		});

	const clean = {
		"README.md": "# Atlas\n\n`shipfr issue list --milestone m-1`\n",
		"docs/adr/0001-x.md": "Decided in SHIP-12 (decision-4).\n",
		"test/fixtures/old.md": "acme-cl7 was here\n",
		"node_modules/pkg/README.md": "sam@acme.io\n",
		".gitignore": "node_modules\n",
		"notes.txt": "acme-cl7\n",
		"packages/core/src/agents.ts": "// SHIP-12: such as agent-1\n",
		"packages/core/test/agents.test.ts": 'const name = "acme-cl";\n',
	};

	it("passes a repository with no private reference, skipping tests, ignored files and other files", () => {
		const result = run(gitRepo(clean, ["README.md"]));
		expect(result.stderr).toBe("");
		expect(result.status).toBe(0);
		expect(result.stdout).toBe("private-refs: 3 files, no private references\n");
	});

	it("fails on a reference added to a tracked or a new file, MDX and source too, naming the file, line and rule", () => {
		const root = gitRepo(
			{
				...clean,
				"README.md": `${clean["README.md"]}\nAsk acme-cl7.\n`,
				"docs/new/guide.markdown": "# Guide\n\nCloned in /Users/sam/code\n",
				"site/docs/page.mdx": "# Page\n\nSee SHIP-12.\n",
				"packages/core/src/agents.ts": 'const hint = "such as acme-cl";\n',
			},
			["README.md"],
		);
		const result = run(root);
		expect(result.status).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("README.md:5:5  agent-name  acme-cl7");
		expect(result.stderr).toContain("docs/new/guide.markdown:3:11  home-path  /Users/sam");
		expect(result.stderr).toContain("site/docs/page.mdx:3:5  tracker-id  SHIP-12");
		expect(result.stderr).toContain("packages/core/src/agents.ts:1:23  agent-name  acme-cl");
		expect(result.stderr).toContain("private-refs: 4 private references in 4 files");
	});

	it("finds no private reference in this repository", () => {
		expect(checkRepo(repo).findings).toEqual([]);
	});
});
