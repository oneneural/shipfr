import { type ComponentType, createElement, lazy, type ReactElement } from "react";
import { mayAskNow, whenKnown } from "./connection.ts";

/**
 * A screen whose code is a chunk of its own. `preload` fetches the chunk, once; it answers nothing, at once, when the
 * chunk is in, so a route's loader never makes a navigation wait for a chunk already loaded.
 */
export type LazyScreen<P extends object> = ((props: P) => ReactElement) & {
	readonly preload: () => Promise<void> | undefined;
};

const loaders: (() => Promise<unknown>)[] = [];
let preloading = false;

/**
 * A screen in a chunk of its own (SHIP-148): the first load carries only the frame, and each view's code arrives when
 * it is first wanted. `load` imports the module and picks its named export (the app has no default exports).
 *
 * The routes call `preload` in their loaders, so the router fetches a view's chunk before it shows the view (and on
 * hover, with intent preloading): the frame and the view appear together, never the frame alone. Once loaded, the
 * screen renders its component directly; until then it is a `React.lazy` that suspends. Every screen made here is
 * also fetched once the first view is up and the browser is idle (`preloadScreens`).
 */
export function lazyScreen<P extends object>(load: () => Promise<ComponentType<P>>): LazyScreen<P> {
	let loaded: ComponentType<P> | null = null;
	let pending: Promise<ComponentType<P>> | undefined;
	const once = (): Promise<ComponentType<P>> => {
		// A chunk that failed to load (the service was gone a moment) is fetched again next time.
		// Code comes only from this page's own service: what answers in its place would run with all the page holds.
		pending ??= whenKnown()
			.then(load)
			.then(
				(component) => {
					loaded = component;
					return component;
				},
				(error: unknown) => {
					pending = undefined;
					throw error;
				},
			);
		return pending;
	};
	if (preloading) whenIdle(once);
	else loaders.push(once);
	const Lazy = lazy(async () => ({ default: await once() }));
	const screen = (props: P): ReactElement =>
		loaded === null ? createElement(Lazy, props) : createElement(loaded, props);
	// A failed preload is left to the screen, which tries again when shown and reports what fails.
	return Object.assign(screen, {
		preload: () =>
			// While the service is away the view is shown without its code, rather than the link seeming dead.
			loaded !== null || !mayAskNow()
				? undefined
				: once().then(
						() => undefined,
						() => undefined,
					),
	});
}

/** Runs `load` when the browser is next idle, and forgets a failure: the screen tries again when it is shown. */
function whenIdle(load: () => Promise<unknown>): void {
	const run = (): void => void load().catch(() => undefined);
	if (typeof window.requestIdleCallback === "function")
		window.requestIdleCallback(run, { timeout: 2000 });
	else window.setTimeout(run, 200);
}

/** Fetches the chunks of several screens; nothing, at once, when they are all in. */
export function preloadAll(...preloads: (Promise<void> | undefined)[]): Promise<void> | undefined {
	const waiting = preloads.filter((p) => p !== undefined);
	return waiting.length === 0 ? undefined : Promise.all(waiting).then(() => undefined);
}

/**
 * Fetches every lazy screen's chunk when the browser is next idle, and from then on each screen a loaded chunk
 * declares (the open issue, which the issues screen holds); once per page.
 */
export function preloadScreens(): void {
	if (preloading) return;
	preloading = true;
	for (const load of loaders.splice(0)) whenIdle(load);
}
