# Changelog

## 3.1.0
- Antigravity (agy) support through a native `.antigravity-plugin/plugin.json`, root `hooks.json` and `scripts/agy.js`, which reuses the Codex adapter. A `read_file` of a skill's `SKILL.md`, a `call_mcp_tool` whose `mcp__<server>__<tool>` name matches `patch-tools`, and a `$skill` mention in the first model call of a turn (`PreInvocation`) queue the patch; agy ignores PostToolUse output, so it is injected as a system message at the next `PreInvocation`. Once per conversation, reset by `SessionStart`.
- Fix: a `$skill` mention followed by sentence punctuation (`Use $tdd.`) no longer reads the dot as part of the name (Codex adapter too).

## 3.0.0
- **Breaking:** patches are global only. `$CLAUDE_PROJECT_DIR/.claude/skills` and `.agents/skills` (Claude Code) and the repository-root lookup (Codex) are no longer read. Move a project patch to `~/.claude/skills` or `~/.agents/skills`, written as a condition the agent checks (e.g. "in a public repo"), and keep project specifics in the project's own AGENTS.md.
- New `writing-patches` skill teaches when to patch, the patch format and where it lives; the README points to it.

## 2.2.1
- Codex MCP patch globs also match server names whose hyphens were normalized to underscores.

## 2.2.0
- Codex hooks inject patches for explicit $skill mentions, observed concrete SKILL.md reads and matching MCP tools. Deduplicate per session/content; compaction resets markers. Keep instruction fallback for implicit skills without an observable read.

## 2.1.0
- A patch whose frontmatter has `patch-tools: <glob> ...` is also injected on the first call of a matching MCP tool in a session (`PostToolUse`, matcher `Skill|mcp__.*`), so it applies when an agent uses the skill's tools without invoking the skill. Once per session, a patch injected through its skill included; compacting the session (`SessionStart` matcher `compact`) clears the marks so it is injected again.

## 2.0.0
- A patch is `S.patch/SKILL.md` (frontmatter `name: S.patch`), was `S-patch`. Rename existing patch directories; `S-patch` is no longer read.

## 1.0.1
- A patch reached through two paths that resolve to one file (`~/.claude/skills/<s>-patch` symlinked to `~/.agents/skills/<s>-patch`) is injected once.

## 1.0.0
- When skill S runs, every `S-patch/SKILL.md` found (global `~/.claude/skills`, `~/.agents/skills`, then project `.claude/skills`, `.agents/skills`) is injected as context, frontmatter stripped. Fires on the Skill tool (`PostToolUse`, a `plugin:` prefix dropped) and when you type `/S` (`UserPromptExpansion`, `command_name`). Silent when no patch exists. New `tests/inject.sh`, run in CI.
