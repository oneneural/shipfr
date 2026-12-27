import type { NoAnswerReason } from "@shipfr/client";
import { oneLine } from "@shipfr/contracts";
import type { ServiceFiles } from "@shipfr/store";

/**
 * Why the service that runs gives no answer, when it is busy with one file (SHIP-707): which file of which project,
 * and what a person can do. Null when it is busy with something else, or gone. Read from the service's note on this
 * machine only; the service never sends it, so another computer never sees another project's file named.
 */
export async function whyBusy(files: ServiceFiles): Promise<NoAnswerReason | null> {
	const busy = await files.readBusy();
	if (busy === null) return null;
	const { project, file, since } = busy;
	const { lock } = await files.read();
	const end = lock === null ? "end its process" : `end its process (pid ${lock.pid})`;
	return {
		// A name can hold anything, and this goes to a terminal.
		message: `It has been working on ${oneLine(file)} of the project in ${oneLine(project)} since ${oneLine(since)}.`,
		hint: `The service answers again once it is through that file. To go on at once, ${end}, then move the file out of its project or make it smaller; ShipFR's files stay as they are.`,
		details: { busy: { project, file, since } },
	};
}
