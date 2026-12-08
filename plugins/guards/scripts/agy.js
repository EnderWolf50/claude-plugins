// Antigravity (agy) adapter. agy names its hook input and output differently from Codex, but runs
// commands the way Codex does (PowerShell on Windows, no backslash halving), so codex.js decides
// and this file only translates: toolCall.args.CommandLine in, {decision: "deny"} or
// injectSteps out. agy fails open on a hook error, so an error here lets the command run.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const event = JSON.parse(fs.readFileSync(0, 'utf8'));
let input;
if (event.hookEventName === 'SessionStart') {
  input = { hook_event_name: 'SessionStart' };
} else if (event.hookEventName === 'PreToolUse' && event.toolCall?.name === 'run_command') {
  const command = event.toolCall.args?.CommandLine;
  if (!command) process.exit(0);
  input = { hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: event.cwd, tool_input: { command } };
} else {
  process.exit(0);
}
const result = spawnSync(process.execPath, [path.join(__dirname, 'codex.js')], { input: JSON.stringify(input), encoding: 'utf8' });
if (result.stderr) process.stderr.write(result.stderr);
if (result.error) process.stderr.write(`guards: ${result.error.message}\n`);
const out = result.stdout?.trim() ? JSON.parse(result.stdout).hookSpecificOutput ?? {} : {};
if (out.permissionDecision === 'deny') {
  process.stdout.write(JSON.stringify({ decision: 'deny', reason: out.permissionDecisionReason }));
} else if (out.additionalContext && input.hook_event_name === 'SessionStart') {
  process.stdout.write(JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: out.additionalContext } }] }));
}
