import type { Examples } from "./examples.ts";

// `shipfr completion --help` ends with these (ADR 0034): one line per shell that saves the script where the shell
// finds it.
export const examples: Examples = {
	happy: [
		[
			"shipfr completion bash > ~/.local/share/bash-completion/completions/shipfr",
			"bash, with bash-completion (mkdir -p the folder first)",
		],
		[
			"shipfr completion zsh > ~/.zfunc/_shipfr",
			"zsh: mkdir -p ~/.zfunc first, and fpath+=(~/.zfunc) before compinit",
		],
		[
			"shipfr completion fish > ~/.config/fish/completions/shipfr.fish",
			"fish (mkdir -p the folder first)",
		],
		[
			"Add-Content $PROFILE 'shipfr completion powershell | Out-String | Invoke-Expression'",
			"PowerShell 7 or Windows PowerShell 5.1: loads it in each new session",
		],
	],
	script: [
		"shipfr completion bash --json | jq -r .data.version",
		"the ShipFR version the script was made from",
	],
};
