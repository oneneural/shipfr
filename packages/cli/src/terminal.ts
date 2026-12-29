import { visibleText } from "@shipfr/contracts";
import type { CliIo, OutputStream } from "./io.ts";
import { COLOURS } from "./style.ts";

/**
 * The run's own streams (ADR 0026): what a command prints for a person passes here on its way to a terminal, whatever
 * printed it: a result, a question, a hint, an error, a warning, help. So what stands on the screen is what the text
 * holds, and no command has to remember it. Only ShipFR's own colours stay escape sequences, and only when they are on.
 *
 * A pipe and a file get what was written, byte for byte: a program reads them.
 */
export function atTerminal(io: CliIo, json: boolean): CliIo {
	const colour = inColour(io, json);
	return { ...io, stdout: shown(io.stdout, colour), stderr: shown(io.stderr, colour) };
}

/** Whether text is coloured: at a terminal, without NO_COLOR or --json. */
export function inColour({ stdout, env }: CliIo, json: boolean): boolean {
	return !json && stdout.isTTY === true && (env.NO_COLOR ?? "") === "";
}

function shown(stream: OutputStream, colour: boolean): OutputStream {
	if (stream.isTTY !== true) return stream;
	const write = (text: string): unknown =>
		stream.write(colour ? aroundColours(text) : visibleText(text));
	// The width is read when it is asked for: a person resizes their terminal.
	return new Proxy(stream, {
		get: (from, name) => (name === "write" ? write : Reflect.get(from, name, from)),
	});
}

/** Everything but ShipFR's own colours, through `visibleText`. */
function aroundColours(text: string): string {
	return text
		.split(COLOURS)
		.map((part, i) => (i % 2 === 1 ? part : visibleText(part)))
		.join("");
}
