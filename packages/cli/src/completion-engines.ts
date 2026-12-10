// The part of each completion script that is the same for every table (ADR 0034, call 2): the function the shell
// calls at Tab. It walks the words typed so far through the lookups `completion.ts` writes from the command table
// (`_shipfr_child`, `_shipfr_flag`, `_shipfr_arg`, `_shipfr_words`, `_shipfr_flags` and the common flags), then
// offers the commands, flags or values that fit. It never runs a program but the shell's own file listing.

/** Shell text as written, except that "$\{" stands for "${", which a template literal would read as its own. */
const shell = (strings: TemplateStringsArray): string =>
	String.raw(strings).replaceAll("$\\{", "${");

export const BASH_ENGINE = shell`# What a value completes to ($1: choices or list and the values, file, folder or none), for the word $2, each
# with prefix $3. A list completes the value after the last comma.
_shipfr_values() {
	local IFS=$' \t\n'
	case $1 in
		choices\ *) COMPREPLY=($(compgen -P "$3" -W "$\{1#choices }" -- "$2")) ;;
		list\ *)
			local before=""
			[[ $2 == *,* ]] && before=$\{2%,*},
			COMPREPLY=($(compgen -P "$3$before" -W "$\{1#list }" -- "$\{2##*,}"))
			;;
		file | folder)
			IFS=$'\n'
			if [[ $1 == file ]]; then
				COMPREPLY=($(compgen -f -P "$3" -- "$2"))
			else
				COMPREPLY=($(compgen -d -P "$3" -- "$2"))
			fi
			compopt -o filenames 2>/dev/null
			;;
	esac
	return 0
}

_shipfr() {
	local r w key="" value="" cur
	local -i n i=1 args=0 ended=0 glue=0 split=0 cword
	local -a words=()
	COMPREPLY=()
	# Bash splits "--sort=title" at "=" (COMP_WORDBREAKS): join the flag, the "=" and its value again.
	for ((n = 0; n <= COMP_CWORD; n++)); do
		w=$\{COMP_WORDS[n]-}
		if ((glue)); then
			glue=0
			if [[ $w != = ]]; then
				words[$\{#words[@]} - 1]+=$w
				continue
			fi
		fi
		if [[ $w == = && $\{#words[@]} -gt 1 && $\{words[$\{#words[@]} - 1]} == --* && $\{words[$\{#words[@]} - 1]} != *=* ]]; then
			words[$\{#words[@]} - 1]+='='
			glue=1
			split=1
			continue
		fi
		split=0
		words+=("$w")
	done
	cword=$\{#words[@]}-1
	cur=$\{words[cword]}
	((cword < 1)) && return 0
	# Walk the words before the cursor: commands, flags (stepping over a value), then arguments.
	while ((i < cword)); do
		w=$\{words[i]}
		i+=1
		if ((ended)); then
			args+=1
			continue
		fi
		case $w in
			--) ended=1 ;;
			-*=*) ;;
			-?*)
				if _shipfr_flag "$key" "$w"; then
					if ((i == cword)); then
						value=$w
					elif [[ $r == required* || $\{words[i]} != -* ]]; then
						i+=1
					fi
				fi
				;;
			*)
				if ((args == 0)) && _shipfr_child "$key" "$w"; then
					key=$r
				else
					args+=1
				fi
				;;
		esac
	done
	if [[ -n $value ]] && _shipfr_flag "$key" "$value"; then
		_shipfr_values "$\{r#* }" "$cur" ""
		[[ $r == optional* && $\{#COMPREPLY[@]} -eq 0 ]] || return 0
	fi
	if ((!ended)); then
		case $cur in
			-*=*)
				# When bash split the word at "=", the word it completes is the value alone.
				if _shipfr_flag "$key" "$\{cur%%=*}"; then
					if ((split)); then
						_shipfr_values "$\{r#* }" "$\{cur#*=}" ""
					else
						_shipfr_values "$\{r#* }" "$\{cur#*=}" "$\{cur%%=*}="
					fi
				fi
				return 0
				;;
			-*)
				r=""
				_shipfr_flags "$key" ""
				COMPREPLY=($(compgen -W "$r $_shipfr_common" -- "$cur"))
				return 0
				;;
		esac
		if ((args == 0)) && _shipfr_words "$key" ""; then
			COMPREPLY=($(compgen -W "$r" -- "$cur"))
			return 0
		fi
	fi
	if _shipfr_arg "$key" "$args"; then
		_shipfr_values "$r" "$cur" ""
	fi
	return 0
}

complete -F _shipfr shipfr`;

export const ZSH_ENGINE = shell`# What a value completes to: choices or list and the values, file, folder or none. A list completes the value
# after the last comma.
_shipfr_values() {
	local -a values
	local list
	case $1 in
		choices\ *)
			list=$\{1#choices }
			values=($\{=list})
			compadd -a values
			;;
		list\ *)
			compset -P '*,'
			list=$\{1#list }
			values=($\{=list})
			compadd -a values
			;;
		file) _files ;;
		folder) _files -/ ;;
	esac
}

_shipfr() {
	# compsys sets the options completion needs (extendedglob among them); emulate would turn them off.
	local r w key="" value="" cur=$\{words[CURRENT]}
	local -a rs
	local -i i=2 args=0 ended=0
	# Walk the words before the cursor: commands, flags (stepping over a value), then arguments.
	while ((i < CURRENT)); do
		w=$\{words[i]}
		i+=1
		if ((ended)); then
			args+=1
			continue
		fi
		case $w in
			--) ended=1 ;;
			-*=*) ;;
			-?*)
				if _shipfr_flag "$key" "$w"; then
					if ((i == CURRENT)); then
						value=$w
					elif [[ $r == required* || $\{words[i]} != -* ]]; then
						i+=1
					fi
				fi
				;;
			*)
				if ((args == 0)) && _shipfr_child "$key" "$w"; then
					key=$r
				else
					args+=1
				fi
				;;
		esac
	done
	if [[ -n $value ]] && _shipfr_flag "$key" "$value"; then
		_shipfr_values "$\{r#* }" && return 0
		[[ $r == optional* ]] || return 1
	fi
	if ((!ended)); then
		case $cur in
			-*=*)
				_shipfr_flag "$key" "$\{cur%%=*}" || return 1
				compset -P '*='
				_shipfr_values "$\{r#* }"
				return
				;;
			-*)
				rs=()
				_shipfr_flags "$key" ""
				rs+=("$\{_shipfr_common[@]}")
				_describe -t options 'flag' rs
				return
				;;
		esac
		if ((args == 0)) && _shipfr_words "$key" ""; then
			_describe -t commands 'command' rs
			return
		fi
	fi
	_shipfr_arg "$key" "$args" && _shipfr_values "$r"
}

if [[ $funcstack[1] == _shipfr ]]; then
	_shipfr "$@"
else
	compdef _shipfr shipfr
fi`;

export const FISH_ENGINE = shell`# What a value completes to ($spec: choices or list and the values, file, folder or none), for $word, with
# $prefix. A list completes the value after the last comma.
function __shipfr_values --argument-names spec word prefix
	set -l parts (string split -- ' ' $spec)
	switch $parts[1]
		case choices
			for value in $parts[2..-1]
				printf '%s%s\n' $prefix $value
			end
		case list
			set -l before ''
			if string match -q -- '*,*' $word
				set before (string replace -r -- '[^,]*$' '' $word)
			end
			for value in $parts[2..-1]
				printf '%s%s%s\n' $prefix $before $value
			end
		case file
			for path in (__fish_complete_path $word)
				printf '%s%s\n' $prefix $path
			end
		case folder
			for path in (__fish_complete_directories $word)
				printf '%s%s\n' $prefix $path
			end
	end
end

function __shipfr_complete
	set -l tokens (commandline -opc)
	set -l cur (commandline -ct)
	set -l key ''
	set -l value ''
	set -l args 0
	set -l ended 0
	set -l i 2
	set -l n (count $tokens)
	# Walk the words before the cursor: commands, flags (stepping over a value), then arguments.
	while test $i -le $n
		set -l w $tokens[$i]
		set i (math $i + 1)
		if test $ended -eq 1
			set args (math $args + 1)
			continue
		end
		switch $w
			case '--'
				set ended 1
			case '-*=*'
			case '-'
				# Standard input as an argument. (fish 4 reads ? as itself, so no '-?*' here.)
				set args (math $args + 1)
			case '-*'
				if set -l spec (__shipfr_flag $key $w)
					if test $i -gt $n
						set value $w
					else if string match -q -- 'required*' $spec; or not string match -q -- '-*' $tokens[$i]
						set i (math $i + 1)
					end
				end
			case '*'
				if test $args -eq 0; and set -l child (__shipfr_child $key $w)
					set key $child
				else
					set args (math $args + 1)
				end
		end
	end
	if test -n "$value"; and set -l spec (__shipfr_flag $key $value)
		set -l found (__shipfr_values (string replace -r -- '^\S+ ' '' $spec) $cur '')
		if test (count $found) -gt 0; or string match -q -- 'required*' $spec
			test (count $found) -gt 0; and printf '%s\n' $found
			return
		end
	end
	if test $ended -eq 0
		switch $cur
			case '-*=*'
				set -l flag (string split -m 1 -- '=' $cur)
				if set -l spec (__shipfr_flag $key $flag[1])
					__shipfr_values (string replace -r -- '^\S+ ' '' $spec) $flag[2] "$flag[1]="
				end
				return
			case '-*'
				__shipfr_flags $key ''
				__shipfr_common
				return
		end
		if test $args -eq 0; and __shipfr_words $key ''
			return
		end
	end
	if set -l spec (__shipfr_arg $key $args)
		__shipfr_values $spec $cur ''
	end
end

complete -c shipfr -e
complete -c shipfr -f -a '(__shipfr_complete)'`;

// PowerShell's engine runs inside the completer's script block, after the lookups as ordinal dictionaries
// ($child, $flag, $commonFlag, $arg, $variadic, $words, $flags and $common): PowerShell's own hash tables ignore case,
// and a command's -s and -S are two flags. It is the walk bash's `_shipfr` does, in the syntax of Windows PowerShell 5.1
// and PowerShell 7 alike: no ternary, no ?? and no && (packages/cli/test/completion-powershell.test.ts).
export const POWERSHELL_ENGINE = shell`	$ordinal = [System.StringComparison]::Ordinal

	# One menu entry: the text, its kind (ParameterName or ParameterValue) and its tooltip, which can't be empty.
	$result = {
		param([string]$text, [string]$tip, [string]$kind)
		if ($tip -eq '') { $tip = $text }
		[System.Management.Automation.CompletionResult]::new($text, $text, $kind, $tip)
	}

	# The answer for a flag that takes a value under the command $at: required or optional, then what it completes to.
	$flagOf = {
		param([string]$at, [string]$name)
		$wanted = $at + '/' + $name
		if ($flag.ContainsKey($wanted)) { return $flag[$wanted] }
		if ($commonFlag.ContainsKey($name)) { return $commonFlag[$name] }
		return $null
	}

	# What a value completes to ($spec: choices or list and the values, file, folder or none), for $word, each with
	# $prefix. A list completes the value after the last comma.
	$values = {
		param([string]$spec, [string]$word, [string]$prefix)
		$parts = $spec.Split(' ')
		$kind = $parts[0]
		if ($kind -ceq 'choices' -or $kind -ceq 'list') {
			$before = ''
			if ($kind -ceq 'list' -and $word.Contains(',')) {
				$at = $word.LastIndexOf(',')
				$before = $word.Substring(0, $at + 1)
				$word = $word.Substring($at + 1)
			}
			for ($i = 1; $i -lt $parts.Count; $i += 1) {
				if ($parts[$i].StartsWith($word, $ordinal)) {
					& $result ($prefix + $before + $parts[$i]) $parts[$i] 'ParameterValue'
				}
			}
		} elseif ($kind -ceq 'file' -or $kind -ceq 'folder') {
			foreach ($found in [System.Management.Automation.CompletionCompleters]::CompleteFilename($word)) {
				if ($kind -ceq 'folder' -and $found.ResultType -ne 'ProviderContainer') { continue }
				[System.Management.Automation.CompletionResult]::new(($prefix + $found.CompletionText), $found.ListItemText, $found.ResultType, $found.ToolTip)
			}
		}
	}

	# The words typed before the cursor; the one at the cursor is $wordToComplete.
	$typed = New-Object 'System.Collections.Generic.List[string]'
	foreach ($element in $commandAst.CommandElements) {
		if ($element.Extent.StartOffset -ge $cursorPosition) { break }
		if ($element -is [System.Management.Automation.Language.StringConstantExpressionAst]) {
			$typed.Add($element.Value)
		} else {
			$typed.Add($element.Extent.Text)
		}
	}
	$cur = [string]$wordToComplete
	$n = $typed.Count
	if ($cur -ne '') { $n -= 1 }
	if ($n -lt 1) { return }

	# Walk the words before the cursor: commands, flags (stepping over a value), then arguments.
	$key = ''
	$value = ''
	$position = 0
	$ended = $false
	$i = 1
	while ($i -lt $n) {
		$w = $typed[$i]
		$i += 1
		if ($ended) {
			$position += 1
			continue
		}
		if ($w -ceq '--') {
			$ended = $true
			continue
		}
		if ($w.Length -gt 1 -and $w.StartsWith('-', $ordinal)) {
			if ($w.Contains('=')) { continue }
			$r = & $flagOf $key $w
			if ($null -ne $r) {
				if ($i -eq $n) {
					$value = $w
				} elseif ($r.StartsWith('required', $ordinal) -or -not $typed[$i].StartsWith('-', $ordinal)) {
					$i += 1
				}
			}
			continue
		}
		$next = $key + '/' + $w
		if ($position -eq 0 -and $child.ContainsKey($next)) {
			$key = $child[$next]
		} else {
			$position += 1
		}
	}
	if ($value -ne '') {
		$r = & $flagOf $key $value
		if ($null -ne $r) {
			$spec = $r.Substring($r.IndexOf(' ') + 1)
			$offered = @(& $values $spec $cur '')
			if (-not ($r.StartsWith('optional', $ordinal) -and $offered.Count -eq 0)) { return $offered }
		}
	}
	if (-not $ended) {
		if ($cur.StartsWith('-', $ordinal) -and $cur.Contains('=')) {
			$at = $cur.IndexOf('=')
			$name = $cur.Substring(0, $at)
			$r = & $flagOf $key $name
			if ($null -ne $r) {
				$spec = $r.Substring($r.IndexOf(' ') + 1)
				$rest = $cur.Substring($at + 1)
				& $values $spec $rest ($name + '=')
			}
			return
		}
		if ($cur.StartsWith('-', $ordinal)) {
			$offered = @()
			if ($flags.ContainsKey($key)) { $offered += $flags[$key] }
			$offered += $common
			for ($j = 0; $j -lt $offered.Count; $j += 2) {
				if ($offered[$j].StartsWith($cur, $ordinal)) { & $result $offered[$j] $offered[$j + 1] 'ParameterName' }
			}
			return
		}
		if ($position -eq 0 -and $words.ContainsKey($key)) {
			$offered = $words[$key]
			for ($j = 0; $j -lt $offered.Count; $j += 2) {
				if ($offered[$j].StartsWith($cur, $ordinal)) { & $result $offered[$j] $offered[$j + 1] 'ParameterValue' }
			}
			return
		}
	}
	$spec = $null
	$at = $key + '/' + $position
	if ($arg.ContainsKey($at)) {
		$spec = $arg[$at]
	} elseif ($variadic.ContainsKey($key)) {
		$spec = $variadic[$key]
	}
	if ($null -ne $spec) { & $values $spec $cur '' }`;
