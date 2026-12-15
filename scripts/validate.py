#!/usr/bin/env python3
"""Validate bundle structure and instruction parity without network."""
import importlib.util
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from install import load_manifest, skill_name

MARKERS = ('static-prefix', 'context-slots')
SLOTS = ('<active_memory>', '<reference_examples>', '<rag_context>', '<learning>')


def check_context_architecture():
    """Prompt markers, slot tags, memory kinds and budget options stay in place."""
    workflow = (ROOT / 'skills/jade-workflow/SKILL.md').read_text(encoding='utf-8')
    for path in ('skills/jade-workflow/SKILL.md', 'AGENTS.md', 'AGENT-PROMPT.md', 'docs/orchestrator-prompt.md'):
        text = (ROOT / path).read_text(encoding='utf-8')
        for name in MARKERS:
            for edge in ('start', 'end'):
                assert text.count(f'<!-- jade:{name}:{edge} -->') == 1, (path, name, edge)
    assert workflow.index('jade:static-prefix:start') < workflow.index('## Pillars'), 'static prefix must come first'
    assert '<!-- jade:static-prefix:start -->' in (ROOT / '.claude/agents/jade.md').read_text(encoding='utf-8')
    for tag in SLOTS:
        assert tag in workflow, tag
    spec = importlib.util.spec_from_file_location('jade_memory', ROOT / 'skills/jade-memory/scripts/memory.py')
    memory = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(memory)
    templates = (ROOT / 'skills/jade-memory/references/templates.md').read_text(encoding='utf-8')
    skill = (ROOT / 'skills/jade-memory/SKILL.md').read_text(encoding='utf-8')
    for kind in memory.KINDS:
        assert '## ' + kind in templates, ('template missing', kind)
        assert '`' + kind + '`' in skill, ('kind not documented', kind)
    for marker in ('brief', '--max-chars', '--max-tokens', 'NO_EVIDENCE'):
        assert marker in skill, ('jade-memory SKILL.md missing', marker)
    economy = (ROOT / 'skills/jade-token-economy/SKILL.md').read_text(encoding='utf-8')
    for marker in ('## Triage', '## Context budget', '## Distill', '## Progressive summary'):
        assert marker in economy, ('jade-token-economy missing', marker)


def main():
    manifest = load_manifest()
    for name in manifest['localSkills']:
        path = ROOT / 'skills' / name / 'SKILL.md'
        assert skill_name(path) == name, name
        assert len(path.read_text(encoding='utf-8').splitlines()) < 500, name
    for path in (ROOT / 'skills').rglob('*.md'):
        for link in re.findall(r'\]\(([^)]+)\)', path.read_text(encoding='utf-8')):
            if '://' not in link and not link.startswith('#'):
                assert (path.parent / link.split('#')[0]).is_file(), (path, link)
    agent = (ROOT / '.claude/agents/jade.md').read_text(encoding='utf-8').split('---', 2)[1]
    listed = re.findall(r'^  - ([a-z0-9-]+)$', agent, re.M)
    assert listed == ['jade-workflow', 'jade-openspec'], listed
    assert manifest['bundleVersion'] == (ROOT / 'VERSION').read_text().strip()
    check_context_architecture()
    subprocess.run([sys.executable, str(ROOT / 'scripts/sync-instructions.py'), '--check'], check=True)
    subprocess.run(['bash', '-n', str(ROOT / 'scripts/install-skills.sh')], check=True)
    print('PASS: manifest, local skills, references, preload and portable instructions.')

if __name__ == '__main__':
    main()
