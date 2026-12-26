import { AlertTriangle } from "lucide-react";
import {
	type ReactElement,
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { whenKnown } from "../connection.ts";
import type { DiagramResult } from "../diagram-render.ts";

/** Whether a `code` element's classes name a Mermaid fence (```mermaid, any case), drawn as a diagram. */
export function isDiagramFence(classes: unknown): boolean {
	return (
		Array.isArray(classes) &&
		classes.some((name) => typeof name === "string" && name.toLowerCase() === "language-mermaid")
	);
}

/** What the block shows: a placeholder until the first drawing, then the diagram or why it couldn't be drawn. */
type DiagramState =
	| { readonly kind: "loading" }
	| DiagramResult
	| { readonly kind: "unloaded"; readonly message: string };

/** Follows `.dark` on <html> (theme.ts), so a diagram is drawn again in the theme the page switches to. */
function subscribeTheme(listener: () => void): () => void {
	const observer = new MutationObserver(listener);
	observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
	return () => observer.disconnect();
}

/** Whether the page is in the dark theme, as it switches. */
export function useDarkTheme(): boolean {
	return useSyncExternalStore(
		subscribeTheme,
		() => document.documentElement.classList.contains("dark"),
		() => false,
	);
}

const BUTTON_CLASS =
	"absolute top-1.5 flex h-7 items-center rounded-sm border bg-background px-2 text-muted-foreground text-xs opacity-0 transition-opacity duration-100 hover:text-foreground focus-visible:opacity-100 group-hover/diagram:opacity-100";

/**
 * A ```mermaid block drawn as a diagram (SHIP-305.4), with a Source toggle to see and copy its text (`source`, the
 * block as a code block). The renderer loads on the first diagram a page shows; until it has drawn, a placeholder
 * holds the place. A diagram that can't be drawn shows why and its source, never a blank. A theme switch draws it
 * again, keeping the old drawing until the new one is ready.
 */
export function DiagramBlock({ text, source }: { text: string; source: ReactNode }): ReactElement {
	const dark = useDarkTheme();
	const [state, setState] = useState<DiagramState>({ kind: "loading" });
	const [showSource, setShowSource] = useState(false);
	const canvas = useRef<HTMLDivElement>(null);

	useEffect(() => {
		let live = true;
		whenKnown()
			.then(() => import("../diagram-render.ts"))
			.then(
				(renderer) => renderer.drawDiagram(text, dark),
				(): DiagramState => ({
					kind: "unloaded",
					message: "The diagram renderer couldn't be loaded. Reload the page to try again.",
				}),
			)
			.then((next) => {
				if (live) setState(next);
			});
		return () => {
			live = false;
		};
	}, [text, dark]);

	useLayoutEffect(() => {
		if (state.kind === "drawn" && !showSource) canvas.current?.replaceChildren(state.svg);
	}, [state, showSource]);

	if (state.kind === "loading") {
		return (
			<div
				data-diagram="loading"
				aria-busy="true"
				className="my-3 rounded-sm border bg-muted/50 px-3 py-2 text-muted-foreground text-xs"
			>
				Drawing diagram…
			</div>
		);
	}
	if (state.kind !== "drawn") {
		return (
			<div data-diagram="failed" className="my-3 rounded-sm border px-3 pt-2 pb-px">
				<p className="flex items-center gap-1.5 font-medium text-callout-warning text-sm">
					<AlertTriangle className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
					Couldn't draw this diagram
				</p>
				<pre
					data-diagram-message=""
					className="mt-1 whitespace-pre-wrap font-mono text-[12px] text-muted-foreground leading-5 [overflow-wrap:anywhere]"
				>
					{state.message}
				</pre>
				{source}
			</div>
		);
	}
	return (
		<div data-diagram={showSource ? "source" : "drawn"} className="group/diagram relative my-3">
			{showSource ? (
				source
			) : (
				<div
					ref={canvas}
					data-diagram-canvas=""
					className="overflow-x-auto overscroll-x-none rounded-sm border bg-background p-3 [&>svg]:mx-auto [&>svg]:block"
				/>
			)}
			<button
				type="button"
				data-diagram-toggle=""
				onClick={() => setShowSource(!showSource)}
				className={`${BUTTON_CLASS} ${showSource ? "right-10" : "right-1.5"}`}
			>
				{showSource ? "Diagram" : "Source"}
			</button>
		</div>
	);
}
