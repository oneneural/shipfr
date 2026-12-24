import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { once } from "node:events";
import { afterEach } from "vitest";

// Ctrl-C on Windows (SHIP-364.23). `child.kill("SIGINT")` there is TerminateProcess: the child ends at once and no
// handler of its runs. A person's Ctrl-C is an event of the console, which Node gives the process as SIGINT. So a Windows
// PowerShell helper joins the child's own console and raises that event in it. The child must have a console of its
// own (`windowsHide: true` gives it a hidden one), or the event would reach the test run too.

const SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$console = Add-Type -PassThru -Namespace ShipfrTest -Name Console -MemberDefinition @'
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool FreeConsole();
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool AttachConsole(uint pid);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool GenerateConsoleCtrlEvent(uint type, uint group);
'@
function Say($line) { [Console]::Out.WriteLine($line); [Console]::Out.Flush() }
Say 'ready'
$child = [uint32][Console]::In.ReadLine()
[void]$console::FreeConsole()
# A process that has only just started has no console to join yet.
for ($n = 0; -not $console::AttachConsole($child); $n++) {
  if ($n -ge 500) { throw "no console to join: error $([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }
  Start-Sleep -Milliseconds 10
}
# The helper is in that console now, so it ignores the event it raises.
[void]$console::SetConsoleCtrlHandler([IntPtr]::Zero, $true)
Say 'joined'
if ([Console]::In.ReadLine() -eq 'press') {
  if (-not $console::GenerateConsoleCtrlEvent(0, 0)) { throw 'the event was refused' }
  Say 'pressed'
  [void][Console]::In.ReadLine()
}
`;

/** Presses Ctrl-C in the console of one process. */
export interface CtrlC {
	/** Joins the console of process `pid`, started with `windowsHide: true`. */
	join(pid: number): Promise<void>;
	/** Presses Ctrl-C there. */
	press(): Promise<void>;
}

/** Each helper still running, with its exit. */
const helpers = new Map<ChildProcessWithoutNullStreams, Promise<unknown>>();

afterEach(async () => {
	for (const [helper, exited] of helpers) {
		helpers.delete(helper);
		helper.stdin.end();
		await exited;
	}
});

/** Starts the helper, on Windows only; it ends with the test. Start it before the process, since it takes seconds. */
export async function ctrlC(): Promise<CtrlC> {
	const helper = spawn(
		"powershell.exe",
		[
			"-NoLogo",
			"-NoProfile",
			"-NonInteractive",
			"-EncodedCommand",
			Buffer.from(SCRIPT, "utf16le").toString("base64"),
		],
		{ windowsHide: true },
	);
	const exited = once(helper, "close").catch(() => undefined);
	helpers.set(helper, exited);
	let stdout = "";
	let stderr = "";
	helper.stderr.on("data", (chunk: Buffer) => {
		stderr += chunk.toString("utf8");
	});
	helper.stdout.on("data", (chunk: Buffer) => {
		stdout += chunk.toString("utf8");
	});
	const said = async (word: string): Promise<void> => {
		while (!stdout.includes(word)) {
			const more = await Promise.race([once(helper.stdout, "data"), exited.then(() => null)]);
			if (more === null && !stdout.includes(word))
				throw new Error(`the Ctrl-C helper ended before it was ${word}: ${stderr}`);
		}
	};
	await said("ready");
	return {
		join: (pid) => {
			helper.stdin.write(`${pid}\n`);
			return said("joined");
		},
		press: () => {
			helper.stdin.write("press\n");
			return said("pressed");
		},
	};
}
