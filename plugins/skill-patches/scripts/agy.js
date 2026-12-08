// Antigravity (agy) adapter. codex.js decides which patches apply; this file translates agy events
// into its input and delivers the result. agy ignores PostToolUse output, so a patch found after a
// tool call waits in PLUGIN_DATA until the next PreInvocation, which can inject a system message.
// agy fails open on a hook error, so an error here only skips the injection.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const event = JSON.parse(fs.readFileSync(0, 'utf8'));
const session = String(event.conversationId || '');
const pending = path.join(process.env.PLUGIN_DATA || os.tmpdir(), 'skill-patches-agy',
  crypto.createHash('sha256').update(session).digest('hex') + '.txt');
const decide = input => {
  const result = spawnSync(process.execPath, [path.join(__dirname, 'codex.js')],
    { input: JSON.stringify({ session_id: session, cwd: event.cwd, ...input }), encoding: 'utf8' });
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) process.stderr.write(`skill-patches: ${result.error.message}\n`);
  return (result.stdout?.trim() ? JSON.parse(result.stdout).hookSpecificOutput?.additionalContext : '') || '';
};
const parts = [];
if (event.hookEventName === 'SessionStart') {
  fs.rmSync(pending, { force: true });
  decide({ hook_event_name: 'SessionStart' });
} else if (event.hookEventName === 'PostToolUse' && !event.error) {
  const { name, args } = event.toolCall || {};
  let input;
  if (name === 'read_file' && args?.Path) {
    input = { tool_name: 'Bash', tool_input: { command: `"${args.Path}"` } };
  } else if (name === 'call_mcp_tool' && args?.ServerName && args?.ToolName) {
    input = { tool_name: `mcp__${args.ServerName}__${args.ToolName}` };
  }
  const context = input && decide({ hook_event_name: 'PostToolUse', ...input });
  if (context) {
    fs.mkdirSync(path.dirname(pending), { recursive: true });
    fs.appendFileSync(pending, context + '\n\n');
  }
} else if (event.hookEventName === 'PreInvocation') {
  if (fs.existsSync(pending)) {
    // Claim the file by rename so two concurrent invocations never inject it twice.
    const claimed = `${pending}.${process.pid}`;
    try { fs.renameSync(pending, claimed); parts.push(fs.readFileSync(claimed, 'utf8').trim()); fs.rmSync(claimed, { force: true }); } catch {}
  }
  if (event.invocationNum === 0 && event.lastUserInput) {
    const context = decide({ hook_event_name: 'UserPromptSubmit', prompt: event.lastUserInput });
    if (context) parts.push(context);
  }
}
if (parts.length) process.stdout.write(JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: parts.join('\n\n') } }] }));
