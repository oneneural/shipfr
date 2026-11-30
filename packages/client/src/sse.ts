/** One dispatched SSE message: its `event` name (`message` when none), its data lines joined, and its `id`. */
export interface SseMessage {
	readonly event: string;
	readonly data: string;
	readonly id: string | undefined;
}

/**
 * An incremental parser for `text/event-stream` (the WHATWG rules ShipFR's stream needs): lines end in LF, CRLF or
 * CR; a line starting with `:` is a comment; `field: value` with one optional space; `data` lines are joined with
 * LF; a blank line dispatches. `retry` is reported on its own. A chunk may end anywhere, even inside a CRLF.
 */
export function createSseParser(handlers: {
	readonly onMessage: (message: SseMessage) => void;
	readonly onRetry?: (ms: number) => void;
}): { feed(chunk: string): void } {
	let buffer = "";
	let event = "";
	let data: string[] = [];
	let id: string | undefined;
	// A chunk that ended in CR: an LF that starts the next one belongs to the same line break.
	let afterCr = false;

	const line = (text: string): void => {
		if (text === "") {
			if (data.length > 0)
				handlers.onMessage({ event: event || "message", data: data.join("\n"), id });
			event = "";
			data = [];
			id = undefined;
			return;
		}
		if (text.startsWith(":")) return;
		const colon = text.indexOf(":");
		const field = colon < 0 ? text : text.slice(0, colon);
		let value = colon < 0 ? "" : text.slice(colon + 1);
		if (value.startsWith(" ")) value = value.slice(1);
		if (field === "event") event = value;
		else if (field === "data") data.push(value);
		else if (field === "id" && !value.includes("\0")) id = value;
		else if (field === "retry" && /^\d+$/.test(value)) handlers.onRetry?.(Number(value));
	};

	return {
		feed(chunk) {
			let text = chunk;
			if (afterCr && text.startsWith("\n")) text = text.slice(1);
			afterCr = false;
			buffer += text;
			for (;;) {
				const at = buffer.search(/[\r\n]/);
				if (at < 0) return;
				const end = buffer[at] === "\r" && buffer[at + 1] === "\n" ? at + 2 : at + 1;
				if (buffer[at] === "\r" && at + 1 === buffer.length) afterCr = true;
				line(buffer.slice(0, at));
				buffer = buffer.slice(end);
			}
		},
	};
}
