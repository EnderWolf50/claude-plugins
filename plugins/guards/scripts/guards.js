#!/usr/bin/env node
// The guards' checks, one process per hook. Claude Code runs it as
//   node guards.js bash         PreToolUse on the Bash tool
//   node guards.js powershell   PreToolUse on the PowerShell tool
//   node guards.js session      SessionStart and SubagentStart
// with the hook event on stdin. codex.js and codex-guard.ps1 use the bash check too.
// The rule text is in rules.json. Bad input or an error lets the command run: a guard, not a sandbox.
//
// Bash: denies commands that change more than the agent knows about, with the narrower command
// to run instead.
//   git add -A / --all / . / :/       stage the paths you created or changed by name
//   git commit -a / --all / -am ...   same, then commit without -a
//   chezmoi apply --force (no target) diff and force-apply one drifted target at a time
//   taskkill /IM, pkill, killall      find the PID, check it, kill by PID
// and rewrites, Claude Code on Windows only:
//   \\ anywhere                       run the command from a file that holds it as written
// Each segment of a compound command (&&, ||, ;, |, &, subshells) is checked on its own;
// for the deny rules, heredoc bodies and quoted strings are data, never commands.
//
// PowerShell: denies a bash heredoc (<<EOF, <<'EOF', <<-EOF), which PowerShell does not have,
// and a kill by name (Stop-Process -Name, kill, spps, taskkill /IM, pkill, killall). Quoted strings
// (across lines too), # comments, <# #> blocks and here-string bodies (@' ... '@, @" ... "@) are data.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const rules = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'rules.json'), 'utf8'));

// rule(key): the denial text of one rule, its do, how and why.
function rule(key) {
  const r = rules()[key];
  return [r.do, r.how, r.why].filter(x => x != null).join(' ');
}

function deny(reason) {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
}

// windows: Claude Code on Windows, whose Bash tool halves \\. GUARDS_PLATFORM (a `uname -s`
// value) stands in for the platform in tests.
function windows() {
  const p = process.env.GUARDS_PLATFORM;
  return p ? /^(MINGW|MSYS|CYGWIN)/.test(p) : process.platform === 'win32';
}

// ---- Bash ----

// Drop heredoc bodies: the lines after `<<WORD` up to the line that is WORD (`<<-`: after tabs).
function stripHeredocs(cmd) {
  const out = [];
  let delim = null, strip = false;
  for (const line of cmd.split('\n')) {
    if (delim !== null) {
      if ((strip ? line.replace(/^\t+/, '') : line) === delim) delim = null;
      continue;
    }
    out.push(line);
    const m = /<<-?[ \t]*["']?[A-Za-z_][A-Za-z0-9_]*["']?/.exec(line);
    if (m && line[m.index - 1] !== '<') {   // <<< is a here-string
      strip = m[0].startsWith('<<-');
      delim = m[0].replace(/^<<-?[ \t]*/, '').replace(/["']/g, '');
    }
  }
  return out.join('\n');
}

// Global options of git that take a value, skipped with it before the subcommand.
const GIT_VALUED = /^(-C|-c|--git-dir|--work-tree|--namespace|--super-prefix|--config-env|--attr-source)$/;

function git(t) {
  let i = 1;
  for (; i < t.length; i++) {
    if (GIT_VALUED.test(t[i])) { i++; continue; }
    if (t[i].startsWith('-')) continue;
    break;
  }
  if (i >= t.length) return '';
  const sub = t[i];
  for (i++; i < t.length; i++) {
    const a = t[i];
    if (sub === 'add') {
      if (['-A', '--all', '--no-ignore-removal', '.', './', ':/'].includes(a) || /^-[A-Za-z]*A/.test(a)) return 'add';
    }
    if (sub === 'commit') {
      if (a === '--') break;
      if (a === '--all') return 'commit';
      if (/^-[A-Za-z]/.test(a)) {
        for (let k = 1; k < a.length; k++) {
          const ch = a[k];
          if (ch === 'a') return 'commit';
          if (/[mCcFt]/.test(ch)) { if (k === a.length - 1) i++; break; }   // takes a value: -m msg, -mmsg
          if (/[Su]/.test(ch)) break;                                      // optional attached value: -uall
        }
      }
    }
  }
  return '';
}

const CHEZMOI_VALUED = /^(-[xicDoSW]|--(exclude|include|cache|color|config|config-format|destination|mode|output|override-data|override-data-file|persistent-state|progress|source|working-tree|age-recipient|age-recipient-file|use-builtin-age|use-builtin-git))$/;

function chezmoi(t) {
  let sub = '', force = false, target = false;
  for (let i = 1; i < t.length; i++) {
    const a = t[i];
    if (a === '--force') force = true;
    else if (a === '-n' || a === '--dry-run' || /^-[A-Za-z]*n[A-Za-z]*$/.test(a)) return '';
    else if (CHEZMOI_VALUED.test(a) || /^-[A-Za-z]*[xicDoSW]$/.test(a)) i++;
    else if (a.startsWith('-')) continue;
    else if (!sub) sub = a;
    else target = true;
  }
  return sub === 'apply' && force && !target ? 'chezmoi' : '';
}

const PREFIX_WORDS = new Set(['!', '$', 'if', 'then', 'elif', 'else', 'do', 'while', 'until', 'time', 'command', 'exec', 'nohup', 'sudo', 'env']);

// bashVerdict(cmd): the rules.json key of the first rule a command breaks, or ''.
function bashVerdict(cmd) {
  const s = stripHeredocs(cmd.replace(/\r/g, ''))
    .replace(/'[^']*'/g, "''")
    .replace(/"([^"\\]|\\.)*"/g, '""')
    .replace(/[0-9]*>&[0-9-]*|&>/g, ' > ');   // redirections, not separators
  for (const seg of s.split(/&&|\|\||[;&|()`{}\n]/)) {
    const t = seg.split(/[ \t]+/).filter(Boolean);
    while (t.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t[0]) || PREFIX_WORDS.has(t[0]))) t.shift();
    if (!t.length) continue;
    const b = t[0].replace(/.*\//, '').toLowerCase().replace(/\.exe$/, '');
    let v = '';
    if (b === 'git') v = git(t);
    else if (b === 'chezmoi') v = chezmoi(t);
    else if (b === 'taskkill') v = t.slice(1).some(a => /^(\/\/?|-)im$/.test(a.toLowerCase())) ? 'kill' : '';   // Git Bash writes /IM as //IM
    else if (b === 'pkill' || b === 'killall') v = 'kill';
    if (v) return v;
  }
  return '';
}

// Claude Code's Bash tool on Windows turns every \\ into \ before bash sees the command, even
// inside single quotes and a quoted heredoc. The hook gets the command before that, so a file
// holds it byte for byte, and the tool runs `source <file>` instead: no backslash left to halve,
// and the file runs in the tool's own shell, from the same directory, so a cd in it carries to the
// next command as the command's own would. Anything that fails on the way falls back to a denial.
function rewrite(input) {
  try {
    const dir = path.resolve(process.env.TMPDIR || os.tmpdir(), 'claude-guards');
    fs.mkdirSync(dir, { recursive: true });
    const day = Date.now() - 24 * 60 * 60 * 1000;   // a day's files are kept
    for (const name of fs.readdirSync(dir)) {
      if (!name.startsWith('cmd.')) continue;
      try { const f = path.join(dir, name); if (fs.statSync(f).mtimeMs < day) fs.unlinkSync(f); } catch {}
    }
    const file = path.join(dir, `cmd.${crypto.randomBytes(6).toString('hex')}`);
    fs.writeFileSync(file, input.tool_input.command + '\n', { flag: 'wx', mode: 0o600 });
    const shown = file.split(path.sep).join('/');   // C:/... reads the same in every shell
    if (/['\\]/.test(shown)) return deny(rule('backslash'));
    const command = `source '${shown}'`;
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        updatedInput: { ...input.tool_input, command },
        additionalContext: `guards: ${rule('rewrite')} This command is in \`${shown}\`.`,
      },
    };
  } catch {
    return deny(rule('backslash'));
  }
}

// bash(input, host): the hook output for a Bash tool call, or null to let it run. Codex does not
// halve backslashes, so host 'codex' skips the rewrite.
function bash(input, host = process.env.GUARDS_HOST) {
  const cmd = input?.tool_input?.command;
  if (typeof cmd !== 'string' || !cmd) return null;
  const verdict = bashVerdict(cmd);
  if (verdict) return deny(rule(verdict));
  if (cmd.includes('\\\\') && host !== 'codex' && windows()) return rewrite(input);
  return null;
}

// ---- PowerShell ----

// a prefix of the parameter name, at least min characters long, as PowerShell accepts it
function param(a, name, min) {
  a = a.replace(/:.*/, '');
  return a.length >= min && name.startsWith(a);
}

// powershellVerdict(cmd): 'heredoc', 'kill' or ''.
function powershellVerdict(cmd) {
  // One pass over the characters; string, block-comment and here-string state carries across lines.
  // The code outside them (a string kept as empty quotes) goes to `code`, checked for kills after.
  let code = '', q = '', inhs = false, close = '', bc = false;
  for (let s of cmd.replace(/\r/g, '').split('\n')) {
    if (inhs) { if (s.startsWith(close)) { inhs = false; s = s.slice(2); } else continue; }
    if (bc) { const p = s.indexOf('#>'); if (p < 0) continue; bc = false; s = s.slice(p + 2); }
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) {
        if (q === '"' && c === '`') i++;
        else if (c === q) { q = ''; code += c; }
        continue;
      }
      if (c === "'" || c === '"') { q = c; code += c; continue; }
      if (c === '#' && (i === 0 || /[ \t;(]/.test(s[i - 1]))) break;
      if (c === '<' && s[i + 1] === '#') {
        const p = s.indexOf('#>', i + 2);
        if (p < 0) { bc = true; break; }
        i = p + 1;
        continue;
      }
      if (c === '@' && /^["'][ \t]*$/.test(s.slice(i + 1)) && (i === 0 || !/[A-Za-z0-9_]/.test(s[i - 1]))) {
        close = s[i + 1] + '@'; inhs = true; code += '""'; break;
      }
      if (c === '<' && s[i + 1] === '<' && /^-?[ \t]*(["']|[A-Za-z_])/.test(s.slice(i + 2))) return 'heredoc';
      code += c;
    }
    if (!q) code += '\n';
  }
  for (const seg of code.split(/[;|&(){}\n]/)) {
    const t = seg.split(/[ \t]+/).filter(Boolean);
    if (!t.length) continue;
    const b = t[0].toLowerCase().replace(/.*[\/\\]/, '').replace(/\.exe$/, '');
    for (const arg of t.slice(1)) {
      const a = arg.toLowerCase();
      if (['stop-process', 'spps', 'kill'].includes(b) && (param(a, '-name', 2) || param(a, '-processname', 3))) return 'kill';
      if (b === 'taskkill' && /^[\/-]im$/.test(a)) return 'kill';
    }
    if (b === 'pkill' || b === 'killall') return 'kill';
  }
  return '';
}

function powershell(input) {
  const cmd = input?.tool_input?.command;
  if (typeof cmd !== 'string' || !cmd) return null;
  const verdict = powershellVerdict(cmd);
  return verdict ? deny(rule(verdict)) : null;
}

// ---- Session context ----

// session(input): one positive line per rule, from the `do` text the denials also use.
function session(input) {
  const event = input?.hook_event_name ?? 'SessionStart';
  if (event !== 'SessionStart' && event !== 'SubagentStart') return null;
  const r = rules();
  const keys = [...r.context.all, ...(windows() ? r.context.claudeWindows : [])];
  const additionalContext = [r.context.intro, ...keys.map(k => `- ${r[k].do}`)].join('\n');
  return { hookSpecificOutput: { hookEventName: event, additionalContext } };
}

module.exports = { bash, bashVerdict, powershell, powershellVerdict, session, rule, deny };

if (require.main === module) {
  const hooks = { bash, powershell, session };
  const hook = hooks[process.argv[2]];
  if (!hook) { process.stderr.write(`guards: usage: node guards.js ${Object.keys(hooks).join('|')}\n`); process.exit(0); }
  let out = null;
  try { out = hook(JSON.parse(fs.readFileSync(0, 'utf8'))); }
  catch (e) { process.stderr.write(`guards: ${e.message}\n`); }
  if (out) process.stdout.write(JSON.stringify(out));
}
