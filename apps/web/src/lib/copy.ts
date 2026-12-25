/**
 * Puts text on the clipboard and says whether it did. A page at a plain `http://` network address (ADR 0022) has no
 * `navigator.clipboard`, so there the browser's older copy command does it: call this from a click, with the text ready.
 */
export async function copyText(text: string): Promise<boolean> {
	if (navigator.clipboard !== undefined) {
		try {
			await navigator.clipboard.writeText(text);
			return true;
		} catch {
			return false;
		}
	}
	let copied = false;
	const give = (event: ClipboardEvent): void => {
		if (event.clipboardData === null) return;
		event.clipboardData.setData("text/plain", text);
		event.preventDefault();
		// Before the page's own handlers, which could put a selection there instead.
		event.stopImmediatePropagation();
		copied = true;
	};
	document.addEventListener("copy", give, { capture: true });
	try {
		return document.execCommand("copy") && copied;
	} catch {
		return false;
	} finally {
		document.removeEventListener("copy", give, { capture: true });
	}
}
