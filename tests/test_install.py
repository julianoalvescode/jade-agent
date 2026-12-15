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

LOCAL_SKILLS = 11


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
            self.assertEqual(len(memory.export(conn, Path(temp) / 'out')), 7)
            conn.close()

    def test_old_database_is_migrated(self):
        memory = load_memory_module()
        with tempfile.TemporaryDirectory() as temp:
            db = Path(temp) / 'memory.db'
            old_schema = memory.SCHEMA.replace(",'flow','handoff'", '')
            raw = sqlite3.connect(db)
            raw.executescript(old_schema)
            raw.execute("INSERT INTO entries (kind, title, body, source, created_at, updated_at) "
                        "VALUES ('lesson', 'Old lesson', 'keep me', 'user', '2026-12-01', '2026-12-01')")
            raw.commit(); raw.close()
            conn = memory.connect(db)
            self.assertEqual(memory.search(conn, 'keep')[0]['title'], 'Old lesson')
            memory.add(conn, 'flow', 'New flow', 'steps', 'test')
            conn.close()

if __name__ == '__main__':
    unittest.main()
