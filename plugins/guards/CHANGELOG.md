# Changelog

## 2.4.0
- Every Claude Code hook is now one Node process: `scripts/guards.js`, run as `node guards.js bash`, `powershell` or `session`, in place of `bash-guard.sh`, `powershell-guard.sh` and `session-context.sh` (removed, with `rules.sh`). The bash scripts started 6 to 20 processes per tool call (bash, jq, tr, awk, cygpath, ...). On a Windows machine where starting a process costs 0.3 to 3.5 s (antivirus, injected DLLs, a busy CPU), that added up past the 10-second hook timeout, and Claude Code reported "didn't answer in time" and ran the command unchecked. The checks, the rule text (`rules.json`) and the `\` rewrite are unchanged. The rewrite now keys on Node's platform (`win32`) rather than `uname -s`, and its file is `cmd.<12 hex digits>`.
- Claude Code needs `node` on PATH. It no longer needs `bash` or `jq`.
- Codex on a POSIX shell runs the Bash check inside `codex.js`, without starting bash or jq. Codex on Windows still parses PowerShell with `codex-guard.ps1`, and the fallback for a command it cannot parse runs `node guards.js bash`.
- Fix: a command whose last word was followed by a space before `&&`, `||` or `;` counted that space as an extra argument, so `chezmoi apply --force && echo done` passed as if it had a target. It is denied now.

## 2.3.0
- Antigravity (`agy`) support. agy converted the Claude Code hooks on `agy plugin install`, but the converted `bash-guard.sh` read `tool_input.command`, which agy does not send (its command is `toolCall.args.CommandLine`), and answered in Claude Code's `hookSpecificOutput` shape, which agy does not read (it wants `{"decision": "deny", "reason": ...}`), so nothing was denied. New `.antigravity-plugin/plugin.json` makes agy load the plugin as a native one, with the root `hooks.json`: a `run_command` `PreToolUse` hook and a `SessionStart` hook, both running `scripts/agy.js`. The adapter translates the event and lets `codex.js` decide, since agy runs commands as Codex does (PowerShell 7 on Windows, no backslash halving), so agy gets the git, chezmoi and kill rules, and the same rule lines at session start as an injected system message. Claude Code and Codex are unchanged.

## 2.2.0
- New `scripts/session-context.sh`, a `SessionStart` (`startup|resume|clear|compact`) and `SubagentStart` hook for Claude Code: adds one positive line per rule to the agent's context, so the first command already follows them. Codex gets the same lines from `codex.js` on its `SessionStart` and `SubagentStart`, without the two Claude Code–only Windows lines.
- New deny rule, killing a process by name: `taskkill /IM` (also `//IM`, as Git Bash writes it, and `-IM`), `pkill` and `killall` in the Bash guard; `Stop-Process -Name` / `-ProcessName` (also abbreviated, `-Name:x`, and the `kill` and `spps` aliases), `taskkill /IM`, `pkill` and `killall` in the PowerShell guard and the Codex adapter. The reason points at finding the PID (`pgrep -af`, `Get-CimInstance Win32_Process` with a `CommandLine` filter), checking it, and killing by PID.
- Claude Code on Windows: a Bash command containing `\\` is no longer denied. The hook writes it byte for byte to a file under `$TMPDIR/claude-guards/` and returns `updatedInput` with `source '<file>'`, so no backslash is left for the Bash tool to halve and a `cd` in the command still moves the tool's shell. The permission decision stays with the normal flow. A deny rule in the same command still wins; if the file cannot be written, the old denial stands. Files older than a day are removed. Codex is unchanged (`GUARDS_HOST=codex`).
- The rule text moved to `scripts/rules.json`, the one source for the denials of every guard (Bash, PowerShell, Codex) and the session context. The Codex adapter's denials now use the same, longer text as Claude Code's.

## 2.1.0
- New `scripts/powershell-guard.sh`, a `PreToolUse` hook on the PowerShell tool for Claude Code: denies a bash heredoc (`<<EOF`, `<<'EOF'`, `<<-EOF`) in a PowerShell command, pointing at a PowerShell here-string (closing `'@` at column 0) or a script file written with the Write tool. Quoted strings (also across lines), comments and here-string bodies are data. New `tests/powershell-guard.sh`, run in CI. The Codex adapter is unchanged.

## 2.0.0
- Removed `scripts/merge-guard.js` and its tests: a PR merge no longer waits for a recorded code review. `SHIP_REVIEWED` and `reviewed-heads` are no longer read.

## 1.3.0
- New `scripts/merge-guard.js`, a `PreToolUse` hook on the Bash and PowerShell tools for Claude Code and on Codex's shell: `gh pr merge` (with `--auto` too), `gh api -X PUT …/pulls/<n>/merge`, `glab mr merge` / `accept` and `glab api --method PUT …/merge_requests/<n>/merge`, wherever they sit in a segment, after a global `-R`, or inside `bash -c` / `pwsh -c` / `eval` / `iex`, look up the head they would merge and pass only when that SHA is in `<git common dir>/reviewed-heads` (the `code-review` skill's patch appends it once a review leaves nothing to fix) or the command attests it with `SHIP_REVIEWED=<sha>` (`$env:SHIP_REVIEWED='<sha>'` in PowerShell) after the user confirmed a review done another way. A record or attestation of an older head does not cover new commits. A GraphQL merge (in the command or in the query file it reads), `xargs` feeding the PR number and a `gh alias set` that merges hide the head and are denied. The lookup runs where the command does (after `cd` / `Set-Location`) with the command's own variables (`GH_REPO`). New `tests/merge-guard.test.js`, run in CI.

## 1.2.0
- Deny a Bash command containing `\\` on Windows (Git Bash, MSYS, Cygwin): Claude Code's Bash tool turns it into `\` before bash runs the command, even inside single quotes and quoted heredocs. The reason points at writing the program to a file and running it by path. The Codex adapter is exempt: `codex.js` sets `GUARDS_HOST=codex` for both its bash and pwsh paths.

## 1.1.0
- Codex plugin manifest and hook adapter. Windows unified exec is parsed with PowerShell AST; POSIX shells reuse the existing Bash guard. No hook trust is granted automatically.

## 1.0.0
- `PreToolUse` (Bash) guard. Denies `git add -A` / `--all` / `.` / `:/` and `git commit -a` / `--all` (also clustered, `-am`), pointing at staging the changed paths by name; and `chezmoi apply --force` without a target, pointing at `chezmoi diff <target>` then `chezmoi apply --force <target>`. Every segment of a compound command is checked, `git -C <dir>` and other global options are skipped, quoted strings and heredoc bodies are data. New `tests/bash-guard.sh`, run in CI.
