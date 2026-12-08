# claude-plugins

EnderWolf50's [Claude Code](https://code.claude.com) plugins, published as the marketplace `enderwolf50`. One repo: the catalog plus every plugin under `plugins/`.

```
claude plugin marketplace add EnderWolf50/claude-plugins
```

| Plugin | Install | What |
|---|---|---|
| [win-toast](plugins/win-toast/) | `claude plugin install win-toast@enderwolf50` | Windows toast notifications with click-to-focus for Windows Terminal |
| [search-tools](plugins/search-tools/) | `claude plugin install search-tools@enderwolf50` | keeps a `tgrep serve` alive only while a session uses a large repo; runs `grep -r` as `rg`, also inside compound commands; reference skill for tgrep / ast-grep / semble / ripgrep |
| [typescript7-lsp](plugins/typescript7-lsp/) | `claude plugin install typescript7-lsp@enderwolf50 --scope project` | TypeScript 7 language server (`tsc --lsp --stdio`), per project, in place of `typescript-lsp` |
| [skill-patches](plugins/skill-patches/) | `claude plugin install skill-patches@enderwolf50` | extend someone else's skill without editing it: injects your global `<skill>.patch` when the skill runs; `writing-patches` skill for writing one |
| [guards](plugins/guards/) | `claude plugin install guards@enderwolf50` | denies `git add -A`, `git commit -a`, `chezmoi apply --force` without a target and a kill by process name, naming the narrower command; on Windows runs a command with a `\\` from a file so the Bash tool cannot halve it; names the rules at session start |

win-toast is Windows-only; search-tools runs on Windows, Linux and macOS; typescript7-lsp needs Bun and a project on TypeScript 7. Each plugin's README covers its own hooks, skills and knobs.

## Codex

The native Codex marketplace exposes `guards`, `skill-patches`, `search-tools` and
the Codex-only `security-guidance` bridge:

```sh
codex plugin marketplace add EnderWolf50/claude-plugins
codex plugin add guards@enderwolf50
codex plugin add skill-patches@enderwolf50
codex plugin add search-tools@enderwolf50
codex plugin add security-guidance@enderwolf50
```

Open `/hooks` to review and trust their definitions, then start a new session. Node is required;
guards also uses Bash/jq on POSIX shells and PowerShell 7 on Windows. The CC and Codex adapters
ship together; CC's existing hooks keep their behavior. guards also ships a native Antigravity (`agy`)
manifest, `.antigravity-plugin/plugin.json`, with its hooks in the plugin's root `hooks.json`. Test adapters with `python .github/test-codex.py`.
Search-tools requires Git Bash/jq on Windows and shares live session records with CC.
The [security bridge](plugins/security-guidance/README.md) uses `uv` and native Codex
review, keeps Stop review off, and reports background results at the next safe point;
Codex does not support CC's automatic asyncRewake.

## Layout

```
.claude-plugin/marketplace.json   catalog — every plugin is "./plugins/<name>"
.github/check-versions.sh         CI: each plugin's version matches across marketplace.json, plugin.json and CHANGELOG.md
plugins/<name>/                   a plugin: .claude-plugin/plugin.json, hooks/, scripts/, skills/, tests/, README, CHANGELOG, CONTEXT.md (glossary)
CONTEXT-MAP.md                    index of the per-plugin glossaries
```

## Releasing

1. Change the plugin, bump `plugins/<name>/.claude-plugin/plugin.json` `version`, add a CHANGELOG entry.
2. Mirror the version in `.claude-plugin/marketplace.json`.
3. Commit and push. Users pick it up with `claude plugin marketplace update enderwolf50` then `claude plugin update <name>@enderwolf50`.

Local development: `claude --plugin-dir D:\claude-plugins\plugins\<name>`.

## History

`win-toast` and `search-tools` were imported with `git subtree` from their former standalone repos (now archived), so their full history is in this repo.
