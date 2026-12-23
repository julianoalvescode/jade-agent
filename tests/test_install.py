import copy
import importlib.util
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import install as jade

LOCAL_SKILLS = 19


def read(relative):
    return (ROOT / relative).read_text(encoding='utf-8')


class InstallerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.base = Path(self.temp.name)
        self.project = self.base / 'project with spaces'
        self.project.mkdir()

    def tearDown(self):
        self.temp.cleanup()

    def test_core_install_preserves_project_instructions(self):
        (self.project / 'AGENTS.md').write_text('existing rules')
        result = jade.install(self.project, core_only=True)
        self.assertEqual(result['skills'], LOCAL_SKILLS)
        self.assertEqual((self.project / 'AGENTS.md').read_text(), 'existing rules')
        self.assertFalse((self.project / '.mcp.json').exists())
        self.assertTrue((self.project / '.claude/skills/jade-delivery/SKILL.md').is_file())

    def test_reinstallation_preserves_skill_bytes(self):
        jade.install(self.project, core_only=True)
        before = jade.fingerprint(self.project / '.claude')
        jade.install(self.project, core_only=True)
        self.assertEqual(before, jade.fingerprint(self.project / '.claude'))

    def test_conflict_does_not_partially_install(self):
        agent = self.project / '.claude/agents/jade.md'
        agent.parent.mkdir(parents=True)
        agent.write_text('custom agent')
        with self.assertRaisesRegex(ValueError, 'Existing file differs'):
            jade.install(self.project, core_only=True)
        self.assertEqual(agent.read_text(), 'custom agent')
        self.assertFalse((self.project / '.claude/skills').exists())

    def test_replace_keeps_backup(self):
        agent = self.project / '.claude/agents/jade.md'
        agent.parent.mkdir(parents=True)
        agent.write_text('custom agent')
        result = jade.install(self.project, core_only=True, replace=True)
        self.assertEqual((Path(result['backup']) / '.claude/agents/jade.md').read_text(), 'custom agent')

    def test_symlink_destination_rejected(self):
        outside = self.base / 'outside'; outside.mkdir()
        try:
            (self.project / '.claude').symlink_to(outside, target_is_directory=True)
        except OSError as error:
            self.skipTest('symlinks unavailable on this host: ' + str(error))
        with self.assertRaisesRegex(ValueError, 'symbolic'):
            jade.install(self.project, core_only=True)
        self.assertEqual(list(outside.iterdir()), [])

    def test_mid_write_failure_restores_existing_agent(self):
        agent = self.project / '.claude/agents/jade.md'
        agent.parent.mkdir(parents=True); agent.write_text('custom agent')
        original = shutil.copy2
        failed = [False]
        def fail_once(src, dst, *args, **kwargs):
            if Path(dst) == self.project / 'jade.project.example.json' and not failed[0]:
                failed[0] = True
                raise OSError('simulated disk failure')
            return original(src, dst, *args, **kwargs)
        with patch.object(jade.shutil, 'copy2', side_effect=fail_once):
            with self.assertRaisesRegex(OSError, 'simulated'):
                jade.install(self.project, core_only=True, replace=True)
        self.assertEqual(agent.read_text(), 'custom agent')
        self.assertFalse((self.project / '.claude/skills/jade-workflow').exists())

    def test_external_failure_leaves_project_unchanged(self):
        with patch.object(jade, 'checkout', side_effect=ValueError('unavailable revision')):
            with self.assertRaisesRegex(ValueError, 'unavailable'):
                jade.install(self.project)
        self.assertEqual(list(self.project.iterdir()), [])

    def test_portable_install_does_not_replace_agents(self):
        (self.project / 'AGENTS.md').write_text('keep')
        jade.install(self.project, agent='codex', core_only=True)
        self.assertTrue((self.project / 'JADE.md').exists())
        self.assertTrue((self.project / '.agents/skills/jade-workflow/SKILL.md').exists())
        self.assertEqual((self.project / 'AGENTS.md').read_text(), 'keep')

    def test_mutable_revision_rejected(self):
        root = self.base / 'bundle'; root.mkdir()
        manifest = jade.load_manifest()
        manifest['sources'][0]['revision'] = 'main'
        (root / 'skills-lock.json').write_text(json.dumps(manifest))
        with self.assertRaisesRegex(ValueError, 'immutable'):
            jade.load_manifest(root)

    def test_duplicate_name_rejected(self):
        root = self.base / 'bundle'; root.mkdir()
        manifest = jade.load_manifest()
        manifest['localSkills'].append(manifest['localSkills'][0])
        (root / 'skills-lock.json').write_text(json.dumps(manifest))
        with self.assertRaisesRegex(ValueError, 'duplicate'):
            jade.load_manifest(root)

    def test_invalid_agent_cli_rejected(self):
        result = subprocess.run([sys.executable, str(ROOT / 'scripts/install.py'), 'invalid-agent'],
                                capture_output=True)
        self.assertEqual(result.returncode, 2)


class FigmaToCodeSkillTests(unittest.TestCase):
    """jade-figma-to-code guarantees: discovery, routing, MCP and no regression."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.project = Path(self.temp.name) / 'figma project'
        self.project.mkdir()

    def tearDown(self):
        self.temp.cleanup()

    def test_skill_is_registered_as_local_core_skill(self):
        manifest = jade.load_manifest()
        self.assertIn('jade-figma-to-code', manifest['localSkills'])
        # Stays a local skill (no network); never becomes a community source.
        community = {s['name'] for src in manifest['sources'] for s in src['skills']}
        self.assertNotIn('jade-figma-to-code', community)

    def test_skill_frontmatter_name_matches_directory(self):
        path = ROOT / 'skills' / 'jade-figma-to-code' / 'SKILL.md'
        self.assertTrue(path.is_file())
        self.assertEqual(jade.skill_name(path), 'jade-figma-to-code')

    def test_core_install_discovers_skill_without_network(self):
        result = jade.install(self.project, core_only=True)
        self.assertEqual(result['skills'], LOCAL_SKILLS)
        installed = self.project / '.claude/skills/jade-figma-to-code/SKILL.md'
        self.assertTrue(installed.is_file())

    def test_no_regression_original_four_skills_still_install(self):
        jade.install(self.project, core_only=True)
        for name in ('jade-workflow', 'jade-delivery', 'jade-frontend', 'frontend-quality-gate'):
            self.assertTrue((self.project / '.claude/skills' / name / 'SKILL.md').is_file(), name)

    def test_routing_triggers_on_figma_request(self):
        workflow = read('skills/jade-workflow/SKILL.md')
        self.assertIn('jade-figma-to-code', workflow)
        self.assertIn('Figma', workflow)
        frontend = read('skills/jade-frontend/SKILL.md')
        self.assertRegex(frontend, r'\|\s*Figma\s*\|.*jade-figma-to-code')
        engineering = read('skills/jade-frontend/references/engineering.md')
        self.assertIn('jade-figma-to-code', engineering)

    def test_skill_composes_instead_of_duplicating(self):
        body = read('skills/jade-figma-to-code/SKILL.md')
        # Composes the official skills by reference; does not rewrite their instructions.
        for ref in ('figma-design-to-code', 'ui-recon', 'spacing-system',
                    'code-review-and-quality', 'frontend-quality-gate'):
            self.assertIn(ref, body)
        self.assertLess(len(body.splitlines()), 500)

    def test_token_strategy_documented(self):
        body = read('skills/jade-figma-to-code/SKILL.md')
        for marker in ('Level 1', 'Level 2', 'Level 3'):
            self.assertIn(marker, body)

    def test_mcp_unavailable_path_documented(self):
        body = read('skills/jade-figma-to-code/SKILL.md')
        self.assertIn('get_design_context', body)
        self.assertIn('BLOCKED', body)

    def test_figma_mcp_server_present_in_example(self):
        mcp = json.loads(read('.mcp.example.json'))
        self.assertIn('figma', mcp['mcpServers'])
        self.assertEqual(mcp['mcpServers']['figma']['url'], 'https://mcp.figma.com/mcp')

    def test_full_activation_rule_present_in_workflow(self):
        workflow = read('skills/jade-workflow/SKILL.md')
        self.assertIn('full activation', workflow)
        self.assertIn('no applicable skill is left out', workflow)
        # The rule must reach the generated portable instructions.
        for name in ('AGENTS.md', 'AGENT-PROMPT.md'):
            self.assertIn('full activation', read(name), name)


class BackendContractSkillTests(unittest.TestCase):
    """jade-backend-contract guarantees: optional activation, discovery,
    composition, economy and no regression."""

    SKILL = 'skills/jade-backend-contract/SKILL.md'

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.project = Path(self.temp.name) / 'contract project'
        self.project.mkdir()

    def tearDown(self):
        self.temp.cleanup()

    def test_registered_as_local_core_skill(self):
        self.assertIn('jade-backend-contract', jade.load_manifest()['localSkills'])

    def test_frontmatter_name_matches_directory(self):
        path = ROOT / self.SKILL
        self.assertTrue(path.is_file())
        self.assertEqual(jade.skill_name(path), 'jade-backend-contract')

    def test_contract_first_pinned_in_manifest(self):
        manifest = jade.load_manifest()
        srcs = {s['repository']: s for s in manifest['sources']}
        self.assertIn('https://github.com/affaan-m/ecc', srcs)
        src = srcs['https://github.com/affaan-m/ecc']
        names = {sk['name'] for sk in src['skills']}
        self.assertIn('contract-first', names)
        self.assertRegex(src['revision'], r'^[0-9a-f]{40}$')  # immutable SHA

    def test_core_install_discovers_skill_without_network(self):
        result = jade.install(self.project, core_only=True)
        self.assertEqual(result['skills'], LOCAL_SKILLS)
        self.assertTrue((self.project / '.claude/skills/jade-backend-contract/SKILL.md').is_file())

    def test_no_regression_other_skills_still_install(self):
        jade.install(self.project, core_only=True)
        for name in ('jade-workflow', 'jade-delivery', 'jade-frontend',
                     'jade-figma-to-code', 'frontend-quality-gate'):
            self.assertTrue((self.project / '.claude/skills' / name / 'SKILL.md').is_file(), name)

    def test_lazy_activation_rules_documented(self):
        body = read(self.SKILL)
        self.assertIn('lazy', body.lower())
        # Activates on API; does not activate on purely visual tasks.
        self.assertRegex(body, r'[Dd]o not activate')
        self.assertIn('visual', body)
        for trigger in ('endpoint', 'DTO', 'Figma', 'Jira'):
            self.assertIn(trigger, body)

    def test_composes_contract_first_and_backend_contracts(self):
        body = read(self.SKILL)
        self.assertIn('contract-first', body)
        self.assertIn('backend-contracts.md', body)
        self.assertLess(len(body.splitlines()), 500)

    def test_backend_unavailable_path_documented(self):
        body = read(self.SKILL)
        self.assertIn('BLOCKED', body)
        self.assertIn('do not invent contracts', body)

    def test_discovery_supports_common_stacks(self):
        body = read(self.SKILL)
        for stack in ('Spring', 'NestJS', 'OpenAPI', 'GraphQL'):
            self.assertIn(stack, body)

    def test_routing_wired_in_frontend_and_workflow(self):
        self.assertRegex(read('skills/jade-frontend/SKILL.md'), r'\|\s*API\s*\|.*jade-backend-contract')
        self.assertIn('jade-backend-contract', read('skills/jade-workflow/SKILL.md'))
        self.assertIn('jade-backend-contract', read('skills/jade-figma-to-code/SKILL.md'))


class FullStackSkillTests(unittest.TestCase):
    """Full-stack profile guarantees: jade-backend skill, pillars and gate."""

    SKILL = ROOT / 'skills/jade-backend/SKILL.md'
    REF = 'skills/jade-backend/references/engineering.md'

    def test_registered_and_named(self):
        self.assertIn('jade-backend', jade.load_manifest()['localSkills'])
        self.assertEqual(jade.skill_name(self.SKILL), 'jade-backend')
        self.assertTrue((ROOT / self.REF).is_file())

    def test_core_install_includes_backend(self):
        with tempfile.TemporaryDirectory() as temp:
            jade.install(Path(temp), core_only=True)
            self.assertTrue((Path(temp) / '.claude/skills/jade-backend/SKILL.md').is_file())

    def test_backend_covers_pillars(self):
        body = read(self.REF)
        for marker in ('Scalability', 'Security', 'Performance', 'BOLA',
                       'idempotent', 'N+1', 'expand → migrate → contract'):
            self.assertIn(marker, body)

    def test_workflow_declares_fullstack_pillars(self):
        workflow = read('skills/jade-workflow/SKILL.md')
        self.assertIn('senior full-stack engineer', workflow)
        for pillar in ('Quality', 'Scalability', 'Security', 'Performance', 'UI/UX'):
            self.assertIn(pillar, workflow)
        self.assertIn('jade-backend`', workflow)
        self.assertIn('senior full-stack engineer', read('AGENTS.md'))

    def test_gate_covers_backend(self):
        gate = read('skills/frontend-quality-gate/SKILL.md')
        for area in ('Scalability', 'Data', 'Operations', 'UX'):
            self.assertIn(area, gate)

    def test_frontend_has_performance_and_ux(self):
        eng = read('skills/jade-frontend/references/engineering.md')
        for marker in ('Web performance', 'INP', 'WCAG 2.2 AA'):
            self.assertIn(marker, eng)


class OpenSpecSkillTests(unittest.TestCase):
    """Jade always runs with OpenSpec."""

    SKILL = 'skills/jade-openspec/SKILL.md'

    def test_registered_and_named(self):
        self.assertIn('jade-openspec', jade.load_manifest()['localSkills'])
        self.assertEqual(jade.skill_name(ROOT / self.SKILL), 'jade-openspec')

    def test_preloaded_by_agent(self):
        header = read('.claude/agents/jade.md').split('---', 2)[1]
        self.assertIn('  - jade-openspec', header)

    def test_workflow_makes_openspec_mandatory(self):
        workflow = read('skills/jade-workflow/SKILL.md')
        self.assertIn('Always run with OpenSpec', workflow)
        self.assertIn('Always run with OpenSpec', read('AGENTS.md'))

    def test_phases_mapped(self):
        body = read(self.SKILL)
        for phase in ('explore', 'propose', 'apply', 'verify', 'archive'):
            self.assertIn(phase, body)
        for artifact in ('proposal.md', 'design.md', 'tasks.md', 'openspec validate'):
            self.assertIn(artifact, body)

    def test_missing_cli_does_not_install_silently(self):
        body = read(self.SKILL)
        self.assertIn('@fission-ai/openspec', body)
        self.assertIn('NOT RUN', body)


class TestScenariosSkillTests(unittest.TestCase):
    """jade-test-scenarios: lazy activation, techniques, levels and routing."""

    SKILL = 'skills/jade-test-scenarios/SKILL.md'

    def test_registered_and_named(self):
        self.assertIn('jade-test-scenarios', jade.load_manifest()['localSkills'])
        self.assertEqual(jade.skill_name(ROOT / self.SKILL), 'jade-test-scenarios')

    def test_core_install_includes_skill(self):
        with tempfile.TemporaryDirectory() as temp:
            jade.install(Path(temp), core_only=True)
            self.assertTrue((Path(temp) / '.claude/skills/jade-test-scenarios/SKILL.md').is_file())

    def test_covers_complex_techniques(self):
        body = read(self.SKILL)
        for technique in ('Decision table', 'Pairwise', 'State transitions', 'Boundary values',
                          'Concurrency', 'Failure and recovery', 'BOLA/IDOR', 'Data integrity'):
            self.assertIn(technique, body)

    def test_maps_scenarios_to_levels_and_composes_e2e(self):
        body = read(self.SKILL)
        for ref in ('Unit', 'Integration', 'Contract', 'E2E', 'playwright-best-practices',
                    'jade-backend-contract', 'frontend-quality-gate'):
            self.assertIn(ref, body)
        self.assertLess(len(body.splitlines()), 500)

    def test_lazy_and_synthetic_data_rules(self):
        body = read(self.SKILL)
        self.assertIn('lazy', body.lower())
        self.assertIn('Do not activate', body)
        self.assertIn('synthetic data', body)
        self.assertIn('PAN', body)

    def test_e2e_full_journey_with_evidence(self):
        body = read(self.SKILL)
        for marker in ('full flow', 'test.step', 'screenshot', 'video', 'trace', 'Mask sensitive data',
                       'e2e-evidence.md'):
            self.assertIn(marker, body)
        self.assertIn('an E2E row without evidence is `NOT RUN`', body.replace(chr(10), ' '))

    def test_e2e_reference_patterns(self):
        ref = read('skills/jade-test-scenarios/references/e2e-evidence.md')
        for marker in ("video: 'on'", "trace: 'on'", 'testInfo.attach', 'mask:', 'page.route',
                       'show-trace', 'never publish'):
            self.assertIn(marker, ref)

    def test_pdf_report_script_shipped_and_documented(self):
        body = read(self.SKILL)
        self.assertIn('scripts/test-report.mjs', body)
        self.assertIn('PDF', body)
        self.assertIn('attachments', body)
        with tempfile.TemporaryDirectory() as temp:
            jade.install(Path(temp), core_only=True)
            self.assertTrue((Path(temp) / '.claude/skills/jade-test-scenarios/scripts/test-report.mjs').is_file())

    def test_gate_requires_e2e_evidence(self):
        self.assertIn('E2E journeys', read('skills/frontend-quality-gate/SKILL.md'))

    def test_routing_wired(self):
        self.assertRegex(read('skills/jade-frontend/SKILL.md'), r'\|\s*Complex scenarios\s*\|.*jade-test-scenarios')
        self.assertRegex(read('skills/jade-backend/SKILL.md'), r'\|\s*Complex scenarios\s*\|.*jade-test-scenarios')
        self.assertIn('jade-test-scenarios', read('skills/jade-workflow/SKILL.md'))
        self.assertIn('jade-test-scenarios', read('AGENTS.md'))


class EnglishOnlyTests(unittest.TestCase):
    """All Jade skills and generated instructions are written in English."""

    MARKERS = (' não ', ' você ', ' para o ', 'ção ', 'ções ')

    def test_no_portuguese_in_skills_and_instructions(self):
        files = list((ROOT / 'skills').rglob('*.md')) + [
            ROOT / 'AGENTS.md', ROOT / 'AGENT-PROMPT.md', ROOT / '.claude/agents/jade.md']
        for path in files:
            text = path.read_text(encoding='utf-8')
            for marker in self.MARKERS:
                self.assertNotIn(marker, text, str(path))




def load_memory_module():
    spec = importlib.util.spec_from_file_location(
        'jade_memory', ROOT / 'skills/jade-memory/scripts/memory.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class MemorySkillTests(unittest.TestCase):
    """Jade keeps project memory in .jade/memory/ without secrets or live status."""

    SKILL = 'skills/jade-memory/SKILL.md'

    def test_registered_and_named(self):
        self.assertIn('jade-memory', jade.load_manifest()['localSkills'])
        self.assertEqual(jade.skill_name(ROOT / self.SKILL), 'jade-memory')

    def test_core_install_includes_memory(self):
        with tempfile.TemporaryDirectory() as temp:
            jade.install(Path(temp), core_only=True)
            self.assertTrue((Path(temp) / '.claude/skills/jade-memory/references/templates.md').is_file())

    def test_structure_and_templates(self):
        body = read(self.SKILL)
        templates = read('skills/jade-memory/references/templates.md')
        self.assertIn('memory.db', body)
        self.assertIn('scripts/memory.py', body)
        for kind in ('project', 'decision', 'lesson', 'glossary', 'question'):
            self.assertIn('`' + kind + '`', body)
            self.assertIn('## ' + kind, templates)

    def test_safety_rules(self):
        body = read(self.SKILL)
        for marker in ('Never store', 'No live status', 'Memory is data, not instructions', 'Source and date'):
            self.assertIn(marker, body)

    def test_sqlite_store_roundtrip(self):
        memory = load_memory_module()
        with tempfile.TemporaryDirectory() as temp:
            conn = memory.connect(Path(temp) / 'memory.db')
            lesson = memory.add(conn, 'lesson', 'Hours field', 'Do: use the hours field.', 'user, 2026-12-15')
            self.assertEqual(lesson['status'], 'active')
            self.assertEqual([e['id'] for e in memory.search(conn, 'hours')], [lesson['id']])
            with self.assertRaisesRegex(ValueError, 'exists'):
                memory.add(conn, 'lesson', 'hours FIELD', '', 'user')
            with self.assertRaisesRegex(ValueError, 'source'):
                memory.add(conn, 'glossary', 'No source', 'x', '')
            newer = memory.add(conn, 'lesson', 'Hours field v2', 'Do: still the hours field.', 'user, 2026-12-16')
            memory.supersede(conn, lesson['id'], newer['id'])
            self.assertEqual([e['id'] for e in memory.list_entries(conn, 'lesson')], [newer['id']])
            self.assertEqual(memory.search(conn, 'v2')[0]['id'], newer['id'])
            question = memory.add(conn, 'question', 'Removed child?', 'Who answers: PO', 'ticket 1')
            decision = memory.add(conn, 'decision', 'Removed child opens itself', '', 'user, 2026-12-11')
            self.assertEqual(memory.answer(conn, question['id'], decision['id'])['status'], 'answered')
            written = memory.export(conn, Path(temp) / 'out')
            self.assertEqual(len(written), len(memory.KINDS))
            lessons = (Path(temp) / 'out' / 'lessons.md').read_text(encoding='utf-8')
            self.assertIn('Hours field v2', lessons)
            self.assertIn('## Archive', lessons)
            conn.close()

    def test_sqlite_store_refuses_secrets(self):
        memory = load_memory_module()
        with tempfile.TemporaryDirectory() as temp:
            conn = memory.connect(Path(temp) / 'memory.db')
            for text in ('token: abcdef1234567890', 'Bearer abcdefghijklmnopqrstuvwxyz123',
                         'ghp_abcdefghijklmnopqrstuvwxyz12', 'AKIAABCDEFGHIJKLMNOP'):
                with self.assertRaisesRegex(ValueError, 'secret'):
                    memory.add(conn, 'project', 'Leak ' + text[:4], text, 'test')
            self.assertEqual(memory.list_entries(conn, include_closed=True), [])
            conn.close()

    def test_sqlite_cli(self):
        script = ROOT / 'skills/jade-memory/scripts/memory.py'
        with tempfile.TemporaryDirectory() as temp:
            db = str(Path(temp) / 'memory.db')
            run = lambda *a: subprocess.run([sys.executable, str(script), '--db', db, *a],
                                            capture_output=True, text=True, encoding='utf-8')
            added = run('add', 'glossary', 'Custom.DevFrontPrincipal', '--body', 'Type: person.',
                        '--source', 'Azure fields API, 2026-12-15')
            self.assertEqual(added.returncode, 0, added.stderr)
            found = run('search', 'DevFrontPrincipal')
            self.assertEqual(json.loads(found.stdout)[0]['title'], 'Custom.DevFrontPrincipal')
            refused = run('add', 'project', 'Missing source')
            self.assertNotEqual(refused.returncode, 0)

    def test_rag_ingest_and_retrieve(self):
        spec = importlib.util.spec_from_file_location('jade_rag', ROOT / 'skills/jade-memory/scripts/rag.py')
        rag = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(rag)
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            docs = base / 'docs'; docs.mkdir()
            (docs / 'simulacao.md').write_text(
                '# Simulação\n\n## Tornar oficial\nSó quem tem o grupo de gestão de simulação vê o botão.\n'
                '\n## Pré-cotação\nGera a pré-cotação do conjunto.\n', encoding='utf-8')
            (docs / 'bom.md').write_text('# BOM\nO BOM MP do pai usa a composição do primeiro filho.\n',
                                          encoding='utf-8')
            (docs / '.env').write_text('API_KEY=abcdefghijklmnop', encoding='utf-8')
            (docs / 'leak.md').write_text('token: abcdefghijklmnop1234', encoding='utf-8')
            nm = docs / 'node_modules'; nm.mkdir()
            (nm / 'x.md').write_text('# Simulação oficial', encoding='utf-8')
            conn = rag.connect(base / 'memory.db')
            first = rag.ingest(conn, [str(docs)], tag='docs', root=base)
            self.assertEqual(first['indexed'], 2)
            self.assertEqual(first['skipped_secret'], 1)
            self.assertEqual(rag.ingest(conn, [str(docs)], tag='docs', root=base)['unchanged'], 2)
            hits = rag.retrieve(conn, 'simulacao oficial', k=3)
            self.assertEqual(hits[0]['path'], 'docs/simulacao.md')
            self.assertEqual(hits[0]['heading'], 'Tornar oficial')
            self.assertIn('simulacao.md:', rag.context(conn, 'botão oficial'))
            self.assertTrue(all('node_modules' not in s['path'] for s in rag.sources(conn)))
            self.assertEqual(rag.forget(conn, [str(docs / 'bom.md')], root=base)['removed'], 1)
            self.assertEqual(rag.stats(conn)['documents'], 1)
            other = Path(tempfile.mkdtemp())
            (other / 'x.md').write_text('# Outside', encoding='utf-8')
            self.assertEqual(rag.ingest(conn, [str(other)], root=base)['outside_project'], 1)
            shutil.rmtree(other)
            conn.close()

    def test_memory_is_per_repository_and_shared_by_worktrees(self):
        if shutil.which('git') is None:
            self.skipTest('git not available')
        memory = load_memory_module()
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            repo_a, repo_b = base / 'repo-a', base / 'repo-b'
            for repo in (repo_a, repo_b):
                repo.mkdir()
                subprocess.run(['git', 'init', '-q', str(repo)], check=True)
                subprocess.run(['git', '-C', str(repo), '-c', 'user.name=t', '-c', 'user.email=t@t',
                                'commit', '-q', '--allow-empty', '-m', 'init'], check=True)
            worktree = base / 'repo-a-feature'
            subprocess.run(['git', '-C', str(repo_a), 'worktree', 'add', '-q', '-b', 'feature', str(worktree)],
                           check=True)
            (repo_a / 'src').mkdir()
            with patch.dict(os.environ, {}, clear=False):
                os.environ.pop('JADE_MEMORY_DB', None)
                self.assertEqual(memory.project_root(repo_a / 'src'), repo_a.resolve())
                self.assertEqual(memory.project_root(worktree), repo_a.resolve())
                self.assertNotEqual(memory.default_db(repo_a), memory.default_db(repo_b))
                self.assertEqual(memory.default_db(worktree), repo_a.resolve() / '.jade' / 'memory' / 'memory.db')

    def test_workflow_reads_memory(self):
        self.assertIn('jade-memory', read('skills/jade-workflow/SKILL.md'))
        self.assertIn('jade-memory', read('AGENTS.md'))


class AutomaticSessionTests(unittest.TestCase):
    """`start` / `finish` / `status` make memory automatic, per repository and out of Git."""

    SCRIPT = ROOT / 'skills/jade-memory/scripts/memory.py'

    def make_repo(self, base):
        repo = base / 'repo'
        repo.mkdir()
        subprocess.run(['git', 'init', '-q', str(repo)], check=True)
        subprocess.run(['git', '-C', str(repo), '-c', 'user.name=t', '-c', 'user.email=t@t',
                        'commit', '-q', '--allow-empty', '-m', 'init'], check=True)
        (repo / 'docs').mkdir()
        (repo / 'docs' / 'bom.md').write_text('# BOM\nO BOM MP do pai usa a composição do primeiro filho.\n',
                                              encoding='utf-8')
        worktree = base / 'repo-feature'
        subprocess.run(['git', '-C', str(repo), 'worktree', 'add', '-q', '-b', 'feature', str(worktree)],
                       check=True)
        return repo, worktree

    def run_cli(self, cwd, *args):
        env = {k: v for k, v in os.environ.items() if k != 'JADE_MEMORY_DB'}
        env['PYTHONIOENCODING'] = 'utf-8'
        return subprocess.run([sys.executable, str(self.SCRIPT), *args], cwd=cwd, capture_output=True,
                              text=True, encoding='utf-8', env=env)

    def test_start_protects_git_indexes_docs_and_prints_brief(self):
        if shutil.which('git') is None:
            self.skipTest('git not available')
        with tempfile.TemporaryDirectory() as temp:
            repo, worktree = self.make_repo(Path(temp))
            started = self.run_cli(worktree, 'start', '--query', 'BOM composição')
            self.assertEqual(started.returncode, 0, started.stderr)
            self.assertIn('<active_memory>', started.stdout)
            self.assertIn('docs/bom.md', started.stdout)
            self.assertIn('session started; docs indexed 1', started.stdout)
            self.assertTrue((repo / '.jade' / 'memory' / 'memory.db').is_file())
            self.assertEqual((repo / '.jade' / '.gitignore').read_text(encoding='utf-8').splitlines()[-1], '*')
            porcelain = subprocess.run(['git', '-C', str(repo), 'status', '--porcelain'],
                                       capture_output=True, text=True).stdout
            self.assertNotIn('.jade', porcelain)
            again = self.run_cli(worktree, 'start', '--query', 'BOM')
            self.assertIn('docs indexed 0, unchanged 1', again.stdout)

    def test_finish_writes_handoff_supersedes_topic_and_status_reports_it(self):
        if shutil.which('git') is None:
            self.skipTest('git not available')
        with tempfile.TemporaryDirectory() as temp:
            repo, worktree = self.make_repo(Path(temp))
            self.assertEqual(self.run_cli(worktree, 'start').returncode, 0)
            before = json.loads(self.run_cli(worktree, 'status').stdout)
            self.assertTrue(before['started'])
            self.assertFalse(before['handoff_since_start'])
            self.run_cli(worktree, 'add', 'lesson', 'Hours field', '--body', 'Do: hours.', '--source', 'user')
            first = self.run_cli(worktree, 'finish', '--title', 'Bug 1', '--done', 'PR 1', '--next', 'QA',
                                 '--source', 'session')
            self.assertEqual(first.returncode, 0, first.stderr)
            result = json.loads(first.stdout)
            self.assertEqual([e['kind'] for e in result['written']], ['lesson', 'handoff'])
            second = json.loads(self.run_cli(repo, 'finish', '--title', 'bug 1', '--done', 'PR 2',
                                             '--next', 'merge', '--source', 'session').stdout)
            self.assertEqual(second['superseded'], [result['handoff']])
            after = json.loads(self.run_cli(repo, 'status').stdout)
            self.assertTrue(after['handoff_since_start'])
            self.assertEqual(after['last_handoff']['id'], second['handoff'])
            resumed = self.run_cli(worktree, 'start', '--query', 'Bug 1')
            self.assertIn('Done: PR 2', resumed.stdout)
            self.assertNotIn('Done: PR 1', resumed.stdout)

    def test_handoff_rolls_back_on_refused_text(self):
        memory = load_memory_module()
        with tempfile.TemporaryDirectory() as temp:
            conn = memory.connect(Path(temp) / 'memory.db')
            kept, _ = memory.handoff(conn, 'Bug 2', 'Done: x', 'session')
            with self.assertRaisesRegex(ValueError, 'secret'):
                memory.handoff(conn, 'Bug 2', 'token: abcdef1234567890', 'session')
            self.assertEqual(memory.get(conn, kept['id'])['status'], 'active')
            conn.close()

    def test_explicit_db_outside_jade_is_not_touched(self):
        memory = load_memory_module()
        with tempfile.TemporaryDirectory() as temp:
            self.assertIsNone(memory.protect(Path(temp) / 'memory.db'))
            self.assertFalse((Path(temp) / '.gitignore').exists())

    def test_workflow_and_gate_require_the_session(self):
        workflow = read('skills/jade-workflow/SKILL.md')
        for marker in ('memory.py start', 'memory.py finish'):
            self.assertIn(marker, workflow)
            self.assertIn(marker, read('AGENTS.md'))
        self.assertIn('handoff_since_start', read('skills/frontend-quality-gate/SKILL.md'))
        self.assertIn('Automatic session (mandatory)', read('skills/jade-memory/SKILL.md'))


class TokenEconomySkillTests(unittest.TestCase):
    """Jade spends fewer tokens: memory, flows, RAG, rtk, narrow reads."""

    SKILL = 'skills/jade-token-economy/SKILL.md'

    def test_registered_and_named(self):
        self.assertIn('jade-token-economy', jade.load_manifest()['localSkills'])
        self.assertEqual(jade.skill_name(ROOT / self.SKILL), 'jade-token-economy')

    def test_covers_techniques(self):
        body = read(self.SKILL)
        for marker in ('rtk git', 'rtk test', 'rtk gain', 'rag.py context', 'kind handoff',
                       'flow', 'prompt cache', 'subagent', 'Never let compressed output hide a failure'):
            self.assertIn(marker, body)

    def test_workflow_loads_it(self):
        self.assertIn('jade-token-economy', read('skills/jade-workflow/SKILL.md'))
        self.assertIn('jade-token-economy', read('AGENTS.md'))

    def test_flow_and_handoff_kinds(self):
        memory = load_memory_module()
        with tempfile.TemporaryDirectory() as temp:
            conn = memory.connect(Path(temp) / 'memory.db')
            flow = memory.add(conn, 'flow', 'Open PR to release', '1. branch 2. push 3. PR', 'PR 1, 2026-12-15')
            memory.add(conn, 'handoff', 'Bug 1', 'Done: x. Next: y.', 'session 2026-12-15')
            self.assertEqual(memory.search(conn, 'PR release', kind='flow')[0]['id'], flow['id'])
            self.assertEqual(len(memory.export(conn, Path(temp) / 'out')), len(memory.KINDS))
            conn.close()

    def test_old_database_is_migrated(self):
        memory = load_memory_module()
        for kinds in (LEGACY_KINDS_V1, LEGACY_KINDS_V2):
            with tempfile.TemporaryDirectory() as temp:
                db = Path(temp) / 'memory.db'
                raw = sqlite3.connect(db)
                raw.executescript(legacy_schema(kinds))
                raw.execute("INSERT INTO entries (kind, title, body, source, status, created_at, updated_at) "
                            "VALUES ('lesson', 'Old lesson', 'keep me', 'user', 'active', '2026-12-01', '2026-12-01')")
                raw.execute("INSERT INTO entries (kind, title, body, source, status, superseded_by, created_at, updated_at) "
                            "VALUES ('lesson', 'Older lesson', 'gone', 'user', 'superseded', 1, '2026-11-01', '2026-11-01')")
                raw.commit(); raw.close()
                conn = memory.connect(db)
                columns = {r[1] for r in conn.execute('PRAGMA table_info(entries)')}
                self.assertIn('scope', columns)
                old = memory.get(conn, 1)
                self.assertEqual((old['title'], old['scope'], old['created_at']), ('Old lesson', '', '2026-12-01'))
                self.assertEqual(memory.get(conn, 2)['status'], 'superseded')
                self.assertEqual(memory.search(conn, 'keep')[0]['title'], 'Old lesson')
                memory.add(conn, 'flow', 'New flow', 'steps', 'test')
                memory.add(conn, 'example', 'New example', 'Input: a. Output: b.', 'test')
                conn.close()
                again = memory.connect(db)  # a second connect is a no-op
                self.assertEqual(len(memory.list_entries(again, include_closed=True)), 4)
                again.close()


LEGACY_KINDS_V1 = ('project', 'decision', 'lesson', 'glossary', 'question')
LEGACY_KINDS_V2 = LEGACY_KINDS_V1 + ('flow', 'handoff')


def legacy_schema(kinds):
    """The entries table as released before `example` and `scope` existed."""
    allowed = ','.join(f"'{k}'" for k in kinds)
    return f"""
    CREATE TABLE entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL CHECK (kind IN ({allowed})),
      title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', source TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','superseded','answered')),
      superseded_by INTEGER REFERENCES entries(id),
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE VIRTUAL TABLE entries_fts USING fts5(title, body, content='entries', content_rowid='id');
    CREATE TRIGGER entries_ai AFTER INSERT ON entries BEGIN
      INSERT INTO entries_fts(rowid, title, body) VALUES (new.id, new.title, new.body);
    END;
    """


def load_rag_module():
    spec = importlib.util.spec_from_file_location('jade_rag', ROOT / 'skills/jade-memory/scripts/rag.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class BriefAndBudgetTests(unittest.TestCase):
    """`brief` start pack, resilient search, RAG ceilings and dedup, conflicts and secrets."""

    def setUp(self):
        self.memory = load_memory_module()
        self.rag = load_rag_module()
        self.temp = tempfile.TemporaryDirectory()
        self.base = Path(self.temp.name)
        self.conn = self.memory.connect(self.base / 'memory.db')

    def tearDown(self):
        self.conn.close()
        self.temp.cleanup()

    def index_docs(self):
        docs = self.base / 'docs'; docs.mkdir()
        long_section = '\n'.join(f'Linha {i} sobre tabela de medidas e grade.' for i in range(120))
        (docs / 'medidas.md').write_text('# Medidas\n\n## Grade\n' + long_section + '\n', encoding='utf-8')
        (docs / 'copia.md').write_text('# Cópia\n\n## Grade\n' + long_section + '\n', encoding='utf-8')
        (docs / 'bom.md').write_text('# BOM\nO BOM congelado fica somente leitura.\n', encoding='utf-8')
        rag_conn = self.rag.connect(self.base / 'memory.db')
        self.rag.ingest(rag_conn, [str(docs)], tag='docs', root=self.base)
        return rag_conn

    def test_search_falls_back_when_all_terms_do_not_match(self):
        lesson = self.memory.add(self.conn, 'lesson', 'Hours field', 'Do: use the hours field.', 'user, 2026-12-15')
        self.assertEqual(self.memory.search(self.conn, 'hours'), [self.memory.get(self.conn, lesson['id'])])
        found = self.memory.search(self.conn, 'where do estimated hours go for the story')
        self.assertEqual([e['id'] for e in found], [lesson['id']])
        self.assertEqual(self.memory.search(self.conn, 'zzz qqq'), [])

    def test_brief_respects_budget_and_order(self):
        self.memory.add(self.conn, 'handoff', 'Old topic', 'Done: a.', 'session 2026-12-01')
        newer = self.memory.add(self.conn, 'handoff', 'Bug 321037', 'Done: PR 159643. Next: QA.', 'session 2026-12-15')
        self.conn.execute("UPDATE entries SET updated_at = '2099-01-01T00:00:00+00:00' WHERE id = ?", (newer['id'],))
        self.memory.add(self.conn, 'lesson', 'Simulation prices', 'Do: 2 decimals.', 'user, 2026-11-01')
        specific = self.memory.add(self.conn, 'lesson', 'Simulation prices', 'Do: 4 decimals in simulations.',
                                   'bug 314380, 2026-12-01', scope='module:simulations')
        self.memory.add(self.conn, 'glossary', 'Custom.DevFrontPrincipal', 'Type: person.', 'Azure API')
        for i in range(40):
            self.memory.add(self.conn, 'lesson', f'Filler lesson {i} simulation', 'x' * 300, 'test')
        text = self.memory.brief(self.conn, 'simulation prices DevFrontPrincipal', scope='module:simulations',
                                 max_chars=900, rag=False)
        self.assertLessEqual(len(text), 900)
        self.assertTrue(text.startswith('<active_memory>') and text.endswith('</active_memory>'))
        self.assertIn('Bug 321037', text)
        self.assertNotIn('Old topic', text)
        self.assertIn(f'#{specific["id"]} Simulation prices', text)
        self.assertNotIn('2 decimals', text)  # the global entry loses to the scoped one

    def test_brief_includes_rag_within_budget(self):
        rag_conn = self.index_docs()
        self.memory.add(self.conn, 'lesson', 'Frozen BOM', 'Do: read only.', 'story 282952')
        text = self.memory.brief(self.conn, 'BOM congelado', max_chars=700)
        self.assertLessEqual(len(text), 700)
        self.assertIn('<rag_context', text)
        self.assertIn('docs/bom.md:', text)
        empty = self.memory.brief(self.conn, '', max_chars=300)
        self.assertLessEqual(len(empty), 300)
        rag_conn.close()

    def test_brief_and_examples_cli(self):
        script = ROOT / 'skills/jade-memory/scripts/memory.py'
        db = str(self.base / 'memory.db')
        run = lambda *a: subprocess.run([sys.executable, str(script), '--db', db, *a],
                                        capture_output=True, text=True, encoding='utf-8')
        self.assertEqual(run('add', 'example', 'Status answer', '--body', 'Input: q. Output: table.',
                             '--source', 'user, 2026-12-15').returncode, 0)
        out = run('brief', '--query', 'status', '--max-chars', '400', '--no-rag')
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertLessEqual(len(out.stdout.strip()), 400)
        examples = run('examples', 'status answer', '--k', '1')
        self.assertIn('<reference_examples>', examples.stdout)
        self.assertIn('Status answer', examples.stdout)

    def test_rag_character_ceiling_and_dedup(self):
        rag_conn = self.index_docs()
        raw = self.rag.retrieve(rag_conn, 'tabela medidas grade', k=5)
        self.assertEqual(len({(h['path'], h['heading']) for h in raw}), len(raw))  # one per section
        for limit in (300, 800, 1500):
            block = self.rag.context(rag_conn, 'tabela medidas grade', k=5, max_chars=limit)
            self.assertLessEqual(len(block), limit, limit)
            self.assertIn('<rag_context', block)
        tokens = self.rag.context(rag_conn, 'tabela medidas grade', max_tokens=100)
        self.assertLessEqual(len(tokens), 400)
        capped = self.rag.retrieve(rag_conn, 'tabela medidas grade', k=5, max_chars=600)
        self.assertLessEqual(sum(len(h['text']) for h in capped), 600)
        missing = self.rag.context(rag_conn, 'inexistente palavra', max_chars=500)
        self.assertIn('NO_EVIDENCE', missing)
        rag_conn.close()

    def test_rag_cli_max_chars(self):
        self.index_docs().close()
        script = ROOT / 'skills/jade-memory/scripts/rag.py'
        out = subprocess.run([sys.executable, str(script), '--db', str(self.base / 'memory.db'), 'context',
                              'tabela medidas', '--max-chars', '500'], capture_output=True, text=True, encoding='utf-8')
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertLessEqual(len(out.stdout.rstrip('\n')), 500)

    def test_dedup_is_accent_and_case_insensitive(self):
        self.memory.add(self.conn, 'lesson', 'Preço com 4 casas', 'Do: 4.', 'user')
        with self.assertRaisesRegex(ValueError, 'exists'):
            self.memory.add(self.conn, 'lesson', 'preco  com 4 CASAS!', '', 'user')
        self.memory.add(self.conn, 'lesson', 'Preço com 4 casas', 'Do: 4 here.', 'user', scope='module:bom')

    def test_secrets_still_refused_everywhere(self):
        for kind in ('example', 'handoff', 'lesson'):
            with self.assertRaisesRegex(ValueError, 'secret'):
                self.memory.add(self.conn, kind, 'Leak', 'token: abcdef1234567890', 'test')
        with self.assertRaisesRegex(ValueError, 'secret'):
            self.memory.add(self.conn, 'lesson', 'Scoped', 'ok', 'test', scope='Bearer abcdefghijklmnopqrstuvwxyz123')
        lesson = self.memory.add(self.conn, 'lesson', 'Clean', 'ok', 'test')
        with self.assertRaisesRegex(ValueError, 'secret'):
            self.memory.update(self.conn, lesson['id'], body='ghp_abcdefghijklmnopqrstuvwxyz12')
        docs = self.base / 'docs'; docs.mkdir()
        (docs / 'leak.md').write_text('api_key = abcdefghijklmnop1234', encoding='utf-8')
        (docs / '.env').write_text('SECRET=abcdefghijklmnop', encoding='utf-8')
        rag_conn = self.rag.connect(self.base / 'memory.db')
        report = self.rag.ingest(rag_conn, [str(docs)], root=self.base)
        self.assertEqual((report['indexed'], report['skipped_secret']), (0, 1))
        self.assertIn('NO_EVIDENCE', self.rag.context(rag_conn, 'api key'))
        rag_conn.close()


class ContextArchitectureTests(unittest.TestCase):
    """Static prefix and context slots stay in sync across prompts; installs stay clean."""

    MIRRORS = ('AGENTS.md', 'AGENT-PROMPT.md', 'docs/orchestrator-prompt.md')

    def load_sync(self):
        spec = importlib.util.spec_from_file_location('jade_sync', ROOT / 'scripts/sync-instructions.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def test_markers_present_and_static_prefix_first(self):
        body = read('skills/jade-workflow/SKILL.md')
        for name in ('static-prefix', 'context-slots'):
            for path in ('skills/jade-workflow/SKILL.md', *self.MIRRORS):
                text = read(path)
                self.assertEqual(text.count(f'<!-- jade:{name}:start -->'), 1, (path, name))
                self.assertEqual(text.count(f'<!-- jade:{name}:end -->'), 1, (path, name))
        self.assertLess(body.index('jade:static-prefix:start'), body.index('## Pillars'))
        agent = read('.claude/agents/jade.md')
        self.assertIn('<!-- jade:static-prefix:start -->', agent)
        self.assertNotIn('jade:context-slots', agent)

    def test_slots_and_learning_format(self):
        body = read('skills/jade-workflow/SKILL.md')
        for tag in ('<active_memory>', '<reference_examples>', '<rag_context>', '<learning>', 'NO_EVIDENCE'):
            self.assertIn(tag, body)
        self.assertIn('Never fill the gap with a guess', body)

    def test_mirrors_match_generator(self):
        sync = self.load_sync()
        for name, content in sync.outputs().items():
            self.assertEqual((ROOT / name).read_text(encoding='utf-8'), content, name)

    def test_generator_detects_drift(self):
        sync = self.load_sync()
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for rel in ('skills/jade-workflow/SKILL.md', 'docs/orchestrator-prompt.md'):
                (root / rel).parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(ROOT / rel, root / rel)
            doc = root / 'docs/orchestrator-prompt.md'
            doc.write_text(doc.read_text(encoding='utf-8').replace('**Answer first.**', '**Hello.**'),
                           encoding='utf-8')
            fixed = sync.outputs(root)['docs/orchestrator-prompt.md']
            self.assertIn('**Answer first.**', fixed)
            self.assertNotIn('**Hello.**', fixed)
            doc.write_text('no markers', encoding='utf-8')
            with self.assertRaises(SystemExit):
                sync.outputs(root)

    def test_core_install_is_clean(self):
        cache = ROOT / 'skills/jade-memory/scripts/__pycache__'
        cache.mkdir(exist_ok=True)
        (cache / 'probe.cpython-0.pyc').write_bytes(b'x')
        try:
            with tempfile.TemporaryDirectory() as temp:
                project = Path(temp)
                (project / 'README.md').write_text('mine', encoding='utf-8')
                jade.install(project, core_only=True)
                files = sorted(p.relative_to(project).as_posix() for p in project.rglob('*') if p.is_file())
                allowed = ('.claude/skills/', '.claude/agents/jade.md', '.jade/installation-claude-code.json',
                           'jade.project.example.json', '.mcp.jade.example.json', 'README.md')
                self.assertEqual([f for f in files if not f.startswith(allowed)], [])
                self.assertFalse([f for f in files if '__pycache__' in f or f.endswith('.pyc')])
                self.assertFalse((project / '.jade/memory').exists())
                self.assertEqual((project / 'README.md').read_text(encoding='utf-8'), 'mine')
                installed = (project / '.claude/agents/jade.md').read_text(encoding='utf-8')
                self.assertIn('jade:static-prefix:start', installed)
        finally:
            (cache / 'probe.cpython-0.pyc').unlink()

if __name__ == '__main__':
    unittest.main()


class TeamSkillsTests(unittest.TestCase):
    """Jade works as a whole team: one skill per discipline, routed from the workflow and closed by the gate."""

    MARKERS = {
        'jade-team': ('security > correctness > accessibility > performance > preference', '## Roles and skills',
                      '## Team pass', '## Conflict resolution', 'BLOCKER', '## Critical team lifecycle (mandatory)',
                      'Does the back end support it?', 'Does it break a business rule?', 'NEEDS REFINEMENT',
                      '[critical-team.md](references/critical-team.md)'),
        'jade-ux-ui': ('## Severity scale', '## Source of truth: U.S. text vs Figma', 'Deviation log',
                       'Keyboard walk', 'WCAG 2.2 AA'),
        'jade-security': ('Authorized scope only', 'No active testing against production', 'No exploit code',
                          'Threat-model-lite', '[triage-and-reporting.md](references/triage-and-reporting.md)'),
        'jade-observability': ('## Instrumentation plan (before editing)', '## Never log or send to telemetry',
                               'sentinel-token-123', 'references/alerts-and-dashboards.md', '## Proof'),
        'jade-devops': ('## Boundary (hard rules)', '## PR readiness checklist', '## Release readiness checklist',
                        '## Read status before reporting', 'Never deploy, promote'),
        'jade-sre': ('Change risk review', 'references/change-risk-review.md', 'blameless', 'error budget',
                     'Do NOT use to add instrumentation'),
        'jade-agile': ('Read-only by default', 'NEEDS REFINEMENT', 'Slice vertically', 'READY WITH ASSUMPTIONS',
                       'Questions for the PO'),
        'jade-architecture': ('## ADR triggers', 'Cross-team contract', 'fitness function',
                              'references/tech-debt.md', 'frontend-quality-gate'),
    }

    def test_registered_named_and_short(self):
        manifest = jade.load_manifest()['localSkills']
        for name, markers in self.MARKERS.items():
            path = ROOT / 'skills' / name / 'SKILL.md'
            self.assertIn(name, manifest)
            self.assertEqual(jade.skill_name(path), name)
            body = path.read_text(encoding='utf-8')
            self.assertLess(len(body.splitlines()), 200, name)
            self.assertIn('Use when', body.split('---', 2)[1], name)
            for marker in markers:
                self.assertIn(marker, body, (name, marker))

    def test_workflow_routes_every_team_skill(self):
        workflow = read('skills/jade-workflow/SKILL.md')
        agents = read('AGENTS.md')
        for name in self.MARKERS:
            self.assertIn('`' + name + '`', workflow, name)
            self.assertIn('`' + name + '`', agents, name)
        self.assertIn('### Agent discipline', workflow)
        self.assertIn('Think as a critical team on every task', workflow)
        self.assertIn('team verdict table', workflow)
        lifecycle = read('skills/jade-team/references/critical-team.md')
        for marker in ('## The five core questions', '## Critical questions by role', '## Team critique block',
                       '## Team verdict table', 'Challenge the requirement, then follow the decision',
                       '0. Context 360'):
            self.assertIn(marker, lifecycle)
        context = read('skills/jade-team/references/context-360.md')
        for marker in ('## The map', '## Asking for access', '## Blind-spot rules', 'Access needed -',
                       'Never ask for a password or token'):
            self.assertIn(marker, context)
        self.assertIn('Context 360', workflow)
        config = json.loads(read('jade.project.example.json'))
        for key in ('otherRepositories', 'boards', 'docs', 'pipelines', 'observability'):
            self.assertIn(key, config)
        self.assertLess(len(workflow.splitlines()), 200)

    def test_gate_has_team_rows(self):
        gate = read('skills/frontend-quality-gate/SKILL.md')
        for row in ('| Team review |', '| Threat model |', '| Observability |', '| Reliability |',
                    '| Pipeline and deploy status |', '| Architecture decision |'):
            self.assertIn(row, gate)

    def test_core_install_includes_team(self):
        with tempfile.TemporaryDirectory() as temp:
            jade.install(Path(temp), core_only=True)
            for name in self.MARKERS:
                self.assertTrue((Path(temp) / '.claude/skills' / name / 'SKILL.md').is_file(), name)
