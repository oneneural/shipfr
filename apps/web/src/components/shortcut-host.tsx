import { useRouter, useRouterState } from "@tanstack/react-router";
import { type ReactElement, useEffect, useRef } from "react";
import { type FocusedIssue, requestSelect, useFocusedIssue } from "../issue-focus.ts";
import { back, leave, type Place } from "../places.ts";
import { keepFocus, useShortcutHost, useShortcuts } from "../shortcuts.ts";
import { ShortcutReference } from "./shortcut-reference.tsx";

/** How many paths remember the issue last in focus on them. */
const REMEMBERED = 100;

/**
 * The shortcut map's host, once in the shell (SHIP-299.2): binds the map to the window, keeps the places B goes back
 * to, and holds the reference. A leaf of its own, so a selection that moves re-renders only it.
 */
export function ShortcutHost(): ReactElement {
	useShortcutHost();
	useBack();
	return <ShortcutReference />;
}

/**
 * B: back to the previous selection. Each change of path keeps the place left (`places.ts`) with the issue that was
 * in focus there; B goes to the last one and selects that issue again. Going back keeps no place, so B again goes
 * further back.
 */
function useBack(): void {
	const router = useRouter();
	const location = useRouterState({
		select: (state) => ({ pathname: state.location.pathname, href: state.location.href }),
		structuralSharing: true,
	});
	const places = useRef<readonly Place[]>([]);
	/** The issue last in focus on each path, recorded against the path it was in focus on. */
	const seen = useRef(new Map<string, FocusedIssue>());
	const here = useRef(location);
	const returning = useRef(false);
	const focused = useFocusedIssue();

	useEffect(() => {
		if (focused === null) return;
		// The router's location as it is now: the path the issue is in focus on (an issue that opens is on its own path).
		const path = router.state.location.pathname;
		seen.current.delete(path);
		seen.current.set(path, focused);
		if (seen.current.size > REMEMBERED) {
			const oldest = seen.current.keys().next().value;
			if (oldest !== undefined) seen.current.delete(oldest);
		}
	}, [focused, router]);

	useEffect(() => {
		const left = here.current;
		here.current = location;
		if (left.pathname === location.pathname) return;
		if (returning.current) {
			returning.current = false;
			return;
		}
		places.current = leave(
			places.current,
			{ ...left, issue: seen.current.get(left.pathname) ?? null },
			location.pathname,
		);
	}, [location]);

	useShortcuts({
		back: () => {
			const step = back(places.current, router.state.location.pathname);
			if (step === null) return false;
			places.current = step.rest;
			returning.current = true;
			if (step.to.issue !== null) requestSelect(step.to.issue);
			void router.navigate({ href: step.to.href }).then(keepFocus);
			return true;
		},
	});
}
