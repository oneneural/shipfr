import { useCallback, useEffect, useRef, useState } from "react";
import type { TextRecord } from "./issue-sections.ts";
import type { Shown } from "./screens/issue-detail.tsx";
import { keepFocus } from "./shortcuts.ts";

type FullShown = Extract<Shown, { kind: "full" }>;

/** Which of an issue's plan, notes and summary are being edited in place (SHIP-429). */
export interface RecordEditing {
	readonly open: ReadonlySet<TextRecord>;
	readonly start: (name: TextRecord) => void;
	readonly close: (name: TextRecord) => void;
	/** The issue as it was read last, while one is open: its text never leaves the page with the issue. */
	readonly kept: FullShown | null;
}

export function useRecordEditing(shown: Shown | null): RecordEditing {
	const [open, setOpen] = useState<ReadonlySet<TextRecord>>(new Set());
	const last = useRef<FullShown | null>(null);
	if (shown?.kind === "full") last.current = shown;
	const closed = useRef<TextRecord | null>(null);
	const start = useCallback(
		(name: TextRecord): void => setOpen((now) => new Set([...now, name])),
		[],
	);
	const close = useCallback((name: TextRecord): void => {
		closed.current = name;
		setOpen((now) => new Set([...now].filter((each) => each !== name)));
	}, []);
	// Reading goes on from the record's line, so the next key and a screen reader start there.
	// biome-ignore lint/correctness/useExhaustiveDependencies: after a record closed, whichever it was.
	useEffect(() => {
		const name = closed.current;
		if (name === null) return;
		closed.current = null;
		document
			.querySelector<HTMLElement>(`[data-record-toggle="${name}"]`)
			?.focus({ preventScroll: true });
		keepFocus();
	}, [open]);
	return { open, start, close, kept: open.size === 0 ? null : last.current };
}
