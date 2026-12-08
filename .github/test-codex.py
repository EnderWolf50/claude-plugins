"""Cross-platform hook contract checks; no model calls or trusted hooks needed."""
import json
import importlib.util
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]


def invoke(script, event, env=None, args=()):
    result = subprocess.run(["node", str(ROOT / script), *args], input=json.dumps(event), text=True,
                            capture_output=True, env={**os.environ, **(env or {})}, check=True)
    return json.loads(result.stdout) if result.stdout.strip() else {}


class Hooks(unittest.TestCase):
    def test_search_grep(self):
        script = 'plugins/search-tools/scripts/codex.js'
        def run(command):
            return invoke(script, {'hook_event_name':'PreToolUse', 'tool_name':'Bash', 'cwd':str(ROOT),
                                   'tool_input':{'command':command}})
        result = run('grep -rn needle plugins')
        self.assertEqual(result['hookSpecificOutput']['permissionDecision'], 'allow')
        self.assertIn('rg', result['hookSpecificOutput']['updatedInput']['command'])
        self.assertEqual(run('git grep needle'), {})
        self.assertEqual(run('rg -n needle plugins'), {})
        self.assertEqual(run('xargs grep needle')['hookSpecificOutput']['permissionDecision'], 'deny')
        if os.name == 'nt':
            self.assertEqual(run('Write-Output "grep -r x ."'), {})
            self.assertEqual(run('grep -r $pattern .')['hookSpecificOutput']['permissionDecision'], 'deny')
            self.assertEqual(run("$s = @'\ngrep -r x .\n'@\nWrite-Output $s"), {})
            result = run("Write-Output ok; grep -rn 'a|b' plugins | Select-Object -First 2")
            self.assertIn('Write-Output ok;', result['hookSpecificOutput']['updatedInput']['command'])

    def test_security(self):
        spec = importlib.util.spec_from_file_location('security', ROOT/'plugins/security-guidance/scripts/codex.py')
        security = importlib.util.module_from_spec(spec); spec.loader.exec_module(security)
        self.assertEqual(len(security.SECURITY_PATTERNS), 25)
        matches = security.pattern_matches('src/load.py', 'pickle.loads(payload)')
        self.assertIn('pickle_deserialization', matches)
        self.assertFalse(security.pattern_matches('README.md', 'new Function'))
        files = list(security.patch_files('*** Begin Patch\n*** Update File: a.py\n@@\n-old\n+pickle.loads(payload)\n*** Add File: b.ts\n+eval(input)\n*** End Patch'))
        self.assertEqual(len(files), 2)
        self.assertNotIn('old', files[0][1])
        self.assertEqual(list(security.git_commands('echo "git commit"', str(ROOT))), [])
        self.assertEqual(list(security.git_commands('git -C "other dir" commit -m fix; git push', str(ROOT))),
                         [(str(ROOT/'other dir'), 'commit'), (str(ROOT), 'push')])
        self.assertFalse(list(security.git_commands('git -C $repo commit -m fix', str(ROOT))))
        with tempfile.TemporaryDirectory() as temporary:
            state = Path(temporary)
            sha = 'a'*40
            def reviewer(command, **kwargs):
                self.assertIn('--ephemeral', command)
                self.assertIn('hooks', command)
                self.assertIn('sandbox_mode="read-only"', command)
                Path(command[command.index('-o')+1]).write_text('No security findings.')
                return subprocess.CompletedProcess(command, 0, '', '')
            with patch.object(security.subprocess, 'run', side_effect=reviewer) as mock:
                self.assertIn('No security findings.', security.review(ROOT, sha, state))
                self.assertEqual(security.review(ROOT, sha, state), '')
                self.assertEqual(mock.call_count, 1)
            with patch.object(security.subprocess, 'run', side_effect=OSError('offline')):
                self.assertIn('could not finish', security.review(ROOT, 'b'*40, state))
            self.assertFalse(list(state.glob('*.lock')))
            self.assertEqual(len(list(state.glob('*.done'))), 1)
            with patch.object(security, 'review', side_effect=AssertionError('Stop must not review')):
                with patch.dict(os.environ, {'PLUGIN_DATA':str(state)}):
                    security.main({'hook_event_name':'Stop'})

    def test_security_commit_capture(self):
        spec = importlib.util.spec_from_file_location('security_integration', ROOT/'plugins/security-guidance/scripts/codex.py')
        security = importlib.util.module_from_spec(spec); spec.loader.exec_module(security)
        with tempfile.TemporaryDirectory() as temporary:
            base = Path(temporary); repo = base/'repo'; repo.mkdir()
            def git(*args):
                return subprocess.run(['git', '-c', 'core.hooksPath='+str(base/'no-hooks'), '-C', str(repo), *args],
                    capture_output=True, text=True, check=True).stdout.strip()
            git('init'); git('config', 'user.name', 'Hook test'); git('config', 'user.email', 'test@example.invalid')
            (repo/'one.txt').write_text('one')
            git('add', 'one.txt'); git('commit', '-m', 'initial')
            event = {'session_id':'test', 'tool_use_id':'commit-one', 'cwd':str(repo),
                     'tool_name':'Bash', 'tool_input':{'command':'git commit -m second'}}
            with patch.dict(os.environ, {'PLUGIN_DATA':str(base/'state')}):
                security.main({**event, 'hook_event_name':'PreToolUse'})
                (repo/'one.txt').write_text('two')
                git('add', 'one.txt'); git('commit', '-m', 'second')
                sha = git('rev-parse', 'HEAD')
                with patch.object(security, 'review', return_value='') as mock:
                    security.main({**event, 'hook_event_name':'PostToolUse'})
                    self.assertEqual(mock.call_args.args[1], sha)
                    security.main({**event, 'hook_event_name':'PostToolUse'})
                    self.assertEqual(mock.call_count, 1)

    def test_guards(self):
        deny = ["git add -A", "git commit -am fix", "git add .", "chezmoi apply --force",
                "git -C somewhere add --all", "echo ok; git add -A", "pkill -f vite", "killall node"]
        allow = ['git add src/app.py', 'git commit -m "fix git add -A"',
                 'chezmoi apply --force ~/.codex/AGENTS.md', 'chezmoi apply --force --dry-run',
                 r"printf '%s' 'a\\b'"]
        if os.name == "nt":
            deny += ['& "C:\\Program Files\\Git\\cmd\\git.exe" add -A', 'if ($true) { git add . }']
            deny += ['Stop-Process -Name node', 'spps -n node -Force', 'taskkill /IM node.exe /F']
            allow += ['Stop-Process -Id 1234', 'taskkill /PID 1234 /F', "Write-Output 'Stop-Process -Name node'"]
            allow += ["$message = @'\ngit add -A\n'@\nWrite-Output $message"]
            allow += ['git commit --message "-a"', 'git commit --file message.txt']
            allow += ["cat <<EOF\na\\\\b\nEOF"]   # pwsh cannot parse it and hands it to guards.js bash
        for command in deny + allow:
            with self.subTest(command=command):
                result = invoke('plugins/guards/scripts/codex.js', {
                    'hook_event_name': 'PreToolUse', 'tool_name': 'Bash', 'tool_input': {'command': command}})
                self.assertEqual(bool(result), command in deny)
                if result:
                    self.assertEqual(result['hookSpecificOutput']['permissionDecision'], 'deny')
                    self.assertGreater(len(result['hookSpecificOutput']['permissionDecisionReason']), 20)
        rules = json.loads((ROOT / 'plugins/guards/scripts/rules.json').read_text(encoding='utf-8'))
        for event in ['SessionStart', 'SubagentStart']:
            with self.subTest(event=event):
                result = invoke('plugins/guards/scripts/codex.js', {'hook_event_name': event, 'source': 'startup'})
                self.assertEqual(result['hookSpecificOutput']['hookEventName'], event)
                text = result['hookSpecificOutput']['additionalContext']
                for key in rules['context']['all']:
                    self.assertIn(rules[key]['do'], text)
                self.assertNotIn(rules['rewrite']['do'], text)   # Codex does not halve backslashes
                self.assertLess(len(text), 10000)

    def test_guards_agy(self):
        script = 'plugins/guards/scripts/agy.js'
        def run(command):
            return invoke(script, {'hookEventName': 'PreToolUse', 'cwd': str(ROOT),
                                   'toolCall': {'id': 'x', 'name': 'run_command', 'args': {'CommandLine': command}}})
        for command in ['git commit -a -m fix', 'git add -A', 'chezmoi apply --force', 'pkill -f vite']:
            with self.subTest(command=command):
                result = run(command)
                self.assertEqual(result['decision'], 'deny')
                self.assertGreater(len(result['reason']), 20)
        for command in ['git commit -m fix', 'git add src/app.py', 'echo ok']:
            with self.subTest(command=command):
                self.assertEqual(run(command), {})
        self.assertEqual(invoke(script, {'hookEventName': 'PreToolUse', 'toolCall': {'name': 'view_file', 'args': {}}}), {})
        rules = json.loads((ROOT / 'plugins/guards/scripts/rules.json').read_text(encoding='utf-8'))
        text = invoke(script, {'hookEventName': 'SessionStart'})['injectSteps'][0]['systemMessage']['systemMessage']
        for key in rules['context']['all']:
            self.assertIn(rules[key]['do'], text)
        self.assertNotIn(rules['rewrite']['do'], text)
        manifest = json.loads((ROOT / 'plugins/guards/.antigravity-plugin/plugin.json').read_text())
        cc = json.loads((ROOT / 'plugins/guards/.claude-plugin/plugin.json').read_text())
        self.assertEqual(manifest['version'], cc['version'])   # agy reinstalls when they differ
        hooks = json.loads((ROOT / 'plugins/guards/hooks.json').read_text())
        self.assertEqual(hooks['guards']['PreToolUse'][0]['hooks'][0]['command'], 'node ./scripts/agy.js')

    def test_patches(self):
        with tempfile.TemporaryDirectory() as temporary:
            base = Path(temporary)
            home, project = base / 'home', base / 'repo'
            (project / '.git').mkdir(parents=True)
            nested = project / 'src'; nested.mkdir()
            skill = home / '.agents/skills/tdd/SKILL.md'
            skill.parent.mkdir(parents=True); skill.write_text('base skill')
            for root, body in [(home / '.agents/skills', 'global override'), (project / '.agents/skills', 'project override')]:
                patch = root / 'tdd.patch/SKILL.md'
                patch.parent.mkdir(parents=True)
                patch.write_text('---\nname: tdd.patch\npatch-tools: mcp__test__* mcp__my-server__*\n---\n' + body)
            env = {'SKILL_PATCHES_HOME': str(home), 'PLUGIN_DATA': str(base / 'state')}
            event = {'hook_event_name': 'UserPromptSubmit', 'session_id': 'one', 'cwd': str(nested), 'prompt': '$tdd build this'}
            run = lambda e: invoke('plugins/skill-patches/scripts/codex.js', e, env)
            text = run(event)['hookSpecificOutput']['additionalContext']
            self.assertIn('global override', text)
            self.assertNotIn('project override', text)
            self.assertEqual(run(event), {})
            run({**event, 'hook_event_name': 'SessionStart', 'source': 'compact'})
            self.assertTrue(run(event))
            mcp = {**event, 'session_id': 'two', 'hook_event_name': 'PostToolUse', 'tool_name': 'mcp__test__read'}
            self.assertTrue(run(mcp))
            self.assertEqual(run(mcp), {})
            self.assertTrue(run({**mcp, 'session_id': 'normalized', 'tool_name': 'mcp__my_server__read'}))
            self.assertEqual(run({**mcp, 'session_id': 'other', 'tool_name': 'mcp__unrelated__read'}), {})
            read = {**event, 'session_id': 'three', 'hook_event_name': 'PostToolUse', 'tool_name': 'Bash', 'tool_input': {'command': f'cat "{skill}"'}}
            self.assertTrue(run(read))
            # Malicious-looking names never become filesystem paths or trigger arbitrary patches.
            self.assertEqual(run({**event, 'session_id': 'four', 'prompt': '$../../tdd'}), {})

    def test_patches_agy(self):
        script = 'plugins/skill-patches/scripts/agy.js'
        with tempfile.TemporaryDirectory() as temporary:
            base = Path(temporary)
            home = base / 'home'
            skill = home / '.agents/skills/tdd/SKILL.md'
            skill.parent.mkdir(parents=True); skill.write_text('base skill')
            patch_file = home / '.agents/skills/tdd.patch/SKILL.md'
            patch_file.parent.mkdir(parents=True)
            patch_file.write_text('---\nname: tdd.patch\npatch-tools: mcp__my-server__*\n---\nglobal override')
            env = {'SKILL_PATCHES_HOME': str(home), 'PLUGIN_DATA': str(base / 'state')}
            def run(name, conversation='one', **fields):
                return invoke(script, {'hookEventName': name, 'conversationId': conversation, 'cwd': str(base), **fields}, env)
            def text(result):
                return result['injectSteps'][0]['systemMessage']['systemMessage']
            def post(tool, args, conversation='one', **fields):
                return run('PostToolUse', conversation, toolCall={'id': 'x', 'name': tool, 'args': args}, **{'error': '', **fields})
            # PostToolUse output never reaches the model: it only records, PreInvocation delivers once.
            self.assertEqual(post('read_file', {'Path': str(skill)}), {})
            first = text(run('PreInvocation', invocationNum=1))
            self.assertIn('Patch for skill tdd', first)
            self.assertIn('global override', first)
            self.assertEqual(run('PreInvocation', invocationNum=2), {})
            self.assertEqual(post('read_file', {'Path': str(skill)}), {})   # once per session
            self.assertEqual(run('PreInvocation', invocationNum=3), {})
            # another conversation has its own marks
            post('read_file', {'Path': str(skill)}, conversation='two')
            self.assertIn('global override', text(run('PreInvocation', 'two', invocationNum=1)))
            # SessionStart resets the marks
            self.assertEqual(run('SessionStart'), {})
            post('read_file', {'Path': str(skill)})
            self.assertIn('global override', text(run('PreInvocation', invocationNum=1)))
            # an explicit mention in the first model call of a turn
            self.assertEqual(run('PreInvocation', 'three', invocationNum=1, lastUserInput='$tdd go'), {})
            self.assertIn('global override', text(run('PreInvocation', 'three', invocationNum=0, lastUserInput='use $tdd now')))
            self.assertEqual(run('PreInvocation', 'three', invocationNum=0, lastUserInput='use $tdd now'), {})
            self.assertEqual(run('PreInvocation', 'four', invocationNum=0, lastUserInput='$../../tdd'), {})
            # sentence punctuation after the name is not part of it
            self.assertIn('global override', text(run('PreInvocation', 'punct', invocationNum=0, lastUserInput='Use $tdd.')))
            # MCP calls map to mcp__<server>__<tool>
            mcp = {'ServerName': 'my-server', 'ToolName': 'read', 'Arguments': {}}
            self.assertEqual(post('call_mcp_tool', mcp, conversation='five'), {})
            self.assertIn('global override', text(run('PreInvocation', 'five', invocationNum=1)))
            post('call_mcp_tool', {**mcp, 'ServerName': 'other'}, conversation='six')
            self.assertEqual(run('PreInvocation', 'six', invocationNum=1), {})
            # a failed tool call, a non-skill read and the patch itself inject nothing
            post('read_file', {'Path': str(skill)}, conversation='seven', error='boom')
            post('read_file', {'Path': str(base / 'x.txt')}, conversation='seven')
            post('read_file', {'Path': str(patch_file)}, conversation='seven')
            self.assertEqual(run('PreInvocation', 'seven', invocationNum=1), {})
        manifest = json.loads((ROOT / 'plugins/skill-patches/.antigravity-plugin/plugin.json').read_text())
        cc = json.loads((ROOT / 'plugins/skill-patches/.claude-plugin/plugin.json').read_text())
        self.assertEqual(manifest['version'], cc['version'])   # agy reinstalls when they differ
        hooks = json.loads((ROOT / 'plugins/skill-patches/hooks.json').read_text())['skill-patches']
        self.assertEqual(hooks['PostToolUse'][0]['matcher'], 'read_file|call_mcp_tool')
        for event in ('PostToolUse', 'PreInvocation', 'SessionStart'):
            self.assertIn('node ./scripts/agy.js', json.dumps(hooks[event]))

    def test_native_catalog_and_manifests(self):
        catalog = json.loads((ROOT / '.agents/plugins/marketplace.json').read_text())
        for plugin in catalog['plugins']:
            directory = ROOT / plugin['source']['path']
            cx = json.loads((directory / '.codex-plugin/plugin.json').read_text())
            if (directory / '.claude-plugin/plugin.json').exists():
                cc = json.loads((directory / '.claude-plugin/plugin.json').read_text())
                self.assertEqual(cc['version'], cx['version'])
            hooks = json.loads((directory / cx['hooks']).read_text())
            self.assertNotIn('UserPromptExpansion', hooks['hooks'])


if __name__ == '__main__':
    unittest.main()
