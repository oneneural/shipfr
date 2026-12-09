import type { HealthCheck, SettingEntry } from "@shipfr/contracts";
import { describe, expect, it } from "vitest";
import {
	detachCommand,
	fixOf,
	networkCommand,
	problemsOf,
	projectSettingsHref,
	setSettingCommand,
	settingText,
	sizeArgument,
} from "../src/settings.ts";

// The settings screen's words and commands (ADR 0034). The browser test checks every command it shows against the
// CLI's own help; these check how values become words and arguments.

const entry = (more: Partial<SettingEntry>): SettingEntry => ({
	name: "limits.document_bytes",
	value: 1024 * 1024,
	default: 1024 * 1024,
	is_default: true,
	min: 4096,
	max: 16 * 1024 * 1024,
	unit: "bytes",
	...more,
});

describe("the settings screen's values and commands", () => {
	it("writes a size as the CLI takes it, and as a person reads it", () => {
		expect([1024, 512 * 1024, 2 * 1024 * 1024, 1024 ** 3, 1000].map(sizeArgument)).toStrictEqual([
			"1KiB",
			"512KiB",
			"2MiB",
			"1GiB",
			"1000",
		]);
		expect(settingText(entry({ value: 2 * 1024 * 1024 }))).toBe("2 MiB");
		expect(settingText(entry({ value: 1000 }))).toBe("1,000 bytes");
		expect(setSettingCommand(entry({ value: 2 * 1024 * 1024 }))).toBe(
			"shipfr settings set limits.document_bytes 2MiB",
		);
	});

	it("says a retention setting in words, and gives an example to set one kept for ever", () => {
		const days = entry({
			name: "retention.evidence_days",
			unit: "days",
			value: null,
			default: null,
		});
		expect(settingText(days)).toBe("Kept for ever");
		expect(setSettingCommand(days)).toBe("shipfr settings set retention.evidence_days 30");
		expect(settingText({ ...days, value: 0 })).toBe("Nothing recorded");
		expect(settingText({ ...days, value: 1 })).toBe("1 day");
		const kinds = entry({ name: "retention.activity_kinds", unit: "kinds", value: null });
		expect(settingText(kinds)).toBe("Every kind");
		expect(setSettingCommand(kinds)).toMatch(
			/^shipfr settings set retention\.activity_kinds \S+,\S+$/,
		);
		expect(setSettingCommand({ ...kinds, value: ["issue.created", "issue.moved"] })).toBe(
			"shipfr settings set retention.activity_kinds issue.created,issue.moved",
		);
	});

	it("offers the network setting's other side, and quotes a path with a space", () => {
		expect(networkCommand(false)).toBe("shipfr service set --network");
		expect(networkCommand(true)).toBe("shipfr service set --no-network");
		expect(detachCommand("/dev/my copy")).toBe("shipfr project detach '/dev/my copy'");
		expect(detachCommand("/dev/copy")).toBe("shipfr project detach /dev/copy");
		expect(detachCommand("")).toBe("shipfr project detach <folder>");
		expect(projectSettingsHref("ATL")).toBe("/settings/projects/ATL");
	});

	it("lists failures before warnings, and splits a fix into words and commands", () => {
		const check = (name: HealthCheck["name"], status: HealthCheck["status"]): HealthCheck => ({
			group: "data",
			name,
			status,
			code: null,
			message: name,
			fix: null,
			details: {},
		});
		expect(
			problemsOf([check("folder", "warn"), check("registry", "ok"), check("stores", "fail")]).map(
				(c) => c.name,
			),
		).toStrictEqual(["stores", "folder"]);
		expect(fixOf("chmod 700 /data")).toStrictEqual({ kind: "command", command: "chmod 700 /data" });
		expect(fixOf("Run `shipfr service stop`, then `shipfr open`.")).toStrictEqual({
			kind: "text",
			parts: [
				{ kind: "text", text: "Run " },
				{ kind: "code", text: "shipfr service stop" },
				{ kind: "text", text: ", then " },
				{ kind: "code", text: "shipfr open" },
				{ kind: "text", text: "." },
			],
		});
	});
});
