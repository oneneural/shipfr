import type { HealthCheck, HealthReport, HealthStatus } from "@shipfr/contracts";
import type { HumanContext } from "./format.ts";
import { printable } from "./plain.ts";

// Human output of `shipfr doctor` (ADR 0034, SHIP-357.5): one aligned line per check, `status group/name message`,
// each warning and failure followed by a dimmed `fix:` line, then the summary.

/** The table and its summary, whatever the outcome: a failed run prints it before the error. */
export function healthReport(given: HealthReport, ctx: HumanContext): string {
	const report = printable(given);
	const { style } = ctx;
	const paint: Record<HealthStatus, (text: string) => string> = {
		ok: style.ok,
		warn: style.warning,
		fail: style.error,
		skipped: style.dim,
	};
	const names = report.checks.map((c) => `${c.group}/${c.name}`);
	const width = Math.max(...names.map((name) => name.length), 0);
	const lines: string[] = [];
	report.checks.forEach((check, i) => {
		const status = check.status.padEnd(7);
		const name = (names[i] ?? "").padEnd(width);
		lines.push(`${paint[check.status](status)} ${name}  ${lineOf(check)}`);
		if (check.fix !== null && (check.status === "warn" || check.status === "fail")) {
			lines.push(style.dim(`${" ".repeat(7)} ${" ".repeat(width)}  fix: ${check.fix}`));
		}
	});
	lines.push("", summaryOf(report));
	return `${lines.join("\n")}\n`;
}

function lineOf(check: HealthCheck): string {
	return check.code === null ? check.message : `${check.message} (${check.code})`;
}

/** "2 problems found, 1 warning; nothing was changed." */
function summaryOf(report: HealthReport): string {
	const { fail, warn, ok, skipped } = report.summary;
	const parts = [
		fail === 0 ? "No problems found" : `${fail} ${fail === 1 ? "problem" : "problems"} found`,
		...(warn > 0 ? [`${warn} ${warn === 1 ? "warning" : "warnings"}`] : []),
		`${ok} ok`,
		...(skipped > 0 ? [`${skipped} skipped`] : []),
	];
	return `${parts.join(", ")}; nothing was changed.`;
}
