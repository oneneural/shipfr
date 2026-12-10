import type { LogSink } from "@shipfr/contracts";
import { bindTestPort, portRefused, portUnavailable } from "../../../test/ports.ts";
import { type RunServiceResult, runService } from "../src/index.ts";

/** Runs the service on a test port (`test/ports.ts`), binding the next one when a port is taken or refused. */
export function onTestPort(
	options: Omit<Parameters<typeof runService>[0], "port">,
): Promise<RunServiceResult> {
	return bindTestPort(async (port) => {
		// Only the attempt that bound its port reaches the caller's log: held until then, passed on after.
		const early: Parameters<LogSink>[] = [];
		let kept = false;
		const log: LogSink = (...line) => {
			if (kept) options.log?.(...line);
			else early.push(line);
		};
		const result = await runService({ ...options, port, log });
		if (
			result.kind === "failed" &&
			(portUnavailable(result.error.details?.reason) || portRefused(result.error.message))
		)
			return undefined;
		kept = true;
		for (const line of early) options.log?.(...line);
		return result;
	});
}
