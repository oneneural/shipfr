import { LIST_PAGE_MAX } from "@shipfr/contracts";
import type { Command } from "commander";
import * as human from "../human.ts";
import { collect, keyedHint, keyOf, type Runner, scopeOf } from "../runner.ts";

// `doc`. Documentation (SHIP-13.2, ADR 0010): mounts in the descriptor; documents stay where they are and are only read.
export function registerDoc(cli: Runner, program: Command): void {
	const doc = program
		.command("doc")
		.description("mount a project's documentation where it is, and read it");

	doc
		.command("list")
		.description("the project's mounts and every document under them, by path")
		.option("--mount <key>", "only this mount's documents")
		.option("--limit <n>", `show at most this many documents (1 to ${LIST_PAGE_MAX}); default all`)
		.option("--cursor <c>", "go on from an earlier page: its next cursor, with the same mount")
		.action(async (_options: unknown, command: Command) => {
			cli.ran = "doc.list";
			const {
				project: chosen,
				mount,
				...paging
			} = command.optsWithGlobals<{
				project?: string;
				mount?: string;
				limit?: string;
				cursor?: string;
			}>();
			const page = cli.pageOf(paging);
			if (page === null) return;
			const outcome = await cli.io.api.listDocs({
				scope: scopeOf(cli.io.cwd, chosen),
				...(mount === undefined ? {} : { mount }),
				...page,
			});
			cli.report("doc.list", outcome, (value, here) => human.docList(value, here));
		});

	doc
		.command("show <path>")
		.description("one document by its path from the project root, as doc list shows it")
		.action(async (path: string, _options: unknown, command: Command) => {
			cli.ran = "doc.show";
			const { project: chosen } = command.optsWithGlobals<{ project?: string }>();
			const outcome = await cli.io.api.showDoc({ scope: scopeOf(cli.io.cwd, chosen), path });
			cli.report("doc.show", outcome, (value, here) => human.docShow(value, here));
		});

	doc
		.command("mount <path>")
		.description(
			"mount a folder, the project root (.) or a Markdown file, relative to the project root, in .shipfr/project.md",
		)
		.option("--key <key>", "the mount's key (default: from the path, such as docs or readme)")
		.option(
			"--exclude <pattern>",
			"leave out matching paths, relative to the mount (* ? and **); repeat for more",
			collect,
			[] as string[],
		)
		.option("--landing <path>", "the mount's landing page, a document relative to the mount")
		.option(
			"--expected-revision <revision>",
			"write only if the descriptor still has this revision",
		)
		.option(
			"--idempotency-key <key>",
			"run it again safely with the same key: it is applied at most once",
		)
		.action(async (path: string, _options: unknown, command: Command) => {
			cli.ran = "doc.mount";
			const options = command.optsWithGlobals<MountOptions>();
			const outcome = await cli.io.api.mountDocs({
				scope: scopeOf(cli.io.cwd, options.project),
				path,
				...(options.key === undefined ? {} : { key: options.key }),
				...(options.exclude.length === 0 ? {} : { exclude: options.exclude }),
				...(options.landing === undefined ? {} : { landing: options.landing }),
				...(options.expectedRevision === undefined
					? {}
					: { expected_revision: options.expectedRevision }),
				...keyOf(options),
			});
			cli.report("doc.mount", keyedHint(outcome, options), (value, here) =>
				human.docMount(value, here),
			);
		});

	doc
		.command("unmount <key>")
		.description("remove a mount from .shipfr/project.md; its files are not touched")
		.option(
			"--expected-revision <revision>",
			"write only if the descriptor still has this revision",
		)
		.option(
			"--idempotency-key <key>",
			"run it again safely with the same key: it is applied at most once",
		)
		.action(async (key: string, _options: unknown, command: Command) => {
			cli.ran = "doc.unmount";
			const options = command.optsWithGlobals<Omit<MountOptions, "exclude">>();
			const outcome = await cli.io.api.unmountDocs({
				scope: scopeOf(cli.io.cwd, options.project),
				key,
				...(options.expectedRevision === undefined
					? {}
					: { expected_revision: options.expectedRevision }),
				...keyOf(options),
			});
			cli.report("doc.unmount", keyedHint(outcome, options), (value, here) =>
				human.docMount(value, here),
			);
		});
}

interface MountOptions {
	readonly project?: string;
	readonly key?: string;
	readonly exclude: string[];
	readonly landing?: string;
	readonly expectedRevision?: string;
	readonly idempotencyKey?: string;
}
