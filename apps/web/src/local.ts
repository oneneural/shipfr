import { useQuery } from "@tanstack/react-query";
import { serviceStatusQuery } from "./api.ts";

/**
 * Whether this page may take the steps only this machine's own pages take (ADR 0034): adding a project folder, and
 * mounting or unmounting docs. True until the service says otherwise, so a page on this machine never waits for it;
 * a page elsewhere that tries anyway is refused with `local_only`, and shows the command then.
 */
export function useLocal(): boolean {
	const { data } = useQuery(serviceStatusQuery);
	return data?.local !== false;
}

/** Whether a refusal is the service's `local_only`: the step is this machine's alone (ADR 0034). */
export function isLocalOnly(error: {
	readonly code: string;
	readonly details?: Readonly<Record<string, unknown>>;
}): boolean {
	return error.code === "service.refused" && error.details?.reason === "local_only";
}
