import type { BindingResult, ProjectRepository } from "@shipfr/contracts";
import { type HumanContext, labelled, shownIn, tilde } from "./format.ts";

// Human output of `project bind` and `project unbind` (ADR 0016), and the repositories `project show` lists.

/** `shipfr (github.com/oneneural/shipfr, whole repository)`. */
function repositoryName(repository: ProjectRepository): string {
	return `${repository.key} (${repository.remote ?? "no remote"}, ${repository.path_base ?? "whole repository"})`;
}

/** Where a repository is on this machine, as `project show` says it. */
export function repositoryPlace(repository: ProjectRepository, ctx: HumanContext): string {
	return repository.local === null
		? `not bound on this machine: run \`shipfr project bind --key ${repository.key}\` in its checkout`
		: `bound here, ${tilde(repository.local.path, ctx.home)}`;
}

export function bindingResult(result: BindingResult, ctx: HumanContext): string {
	const { style } = ctx;
	const { repository, project } = result;
	const name = project.key ?? tilde(project.path, ctx.home);
	const descriptor = shownIn(tilde(project.path, ctx.home), ".shipfr/project.md");
	switch (result.change) {
		case "unchanged":
			return `Repository ${repositoryName(repository)} is already bound to ${name} here. Nothing changed.\n`;
		case "bound":
		case "bound_here": {
			const here = repository.local === null ? "-" : tilde(repository.local.path, ctx.home);
			const shared =
				result.change === "bound"
					? `${descriptor} gained the item: commit it where the project lives (ShipFR doesn't)`
					: `${descriptor} already listed it; only this machine's half was written`;
			return `${style.ok("Bound")} repository ${repositoryName(repository)} to ${name}\n${labelled(
				[
					["Here", here],
					["Shared", shared],
				],
				style,
			)
				.map((line) => `  ${line}`)
				.join("\n")}\n`;
		}
		case "unbound":
			return `${style.ok("Unbound")} repository ${repository.key} from ${name}: removed from ${descriptor} and from this machine.\n`;
		case "unbound_here":
			return `${style.ok("Unbound")} repository ${repository.key} from ${name} on this machine; ${descriptor} still lists it.\n`;
	}
}
