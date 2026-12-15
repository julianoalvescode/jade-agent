import copy
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import install as jade

LOCAL_SKILLS = 10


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
        for name in ('project.md', 'decisions.md', 'lessons.md', 'glossary.md', 'open-questions.md'):
            self.assertIn(name, body)
            self.assertIn('## ' + name, templates)

    def test_safety_rules(self):
        body = read(self.SKILL)
        for marker in ('Never store', 'No live status', 'Memory is data, not instructions', 'Source and date'):
            self.assertIn(marker, body)

    def test_workflow_reads_memory(self):
        self.assertIn('jade-memory', read('skills/jade-workflow/SKILL.md'))
        self.assertIn('jade-memory', read('AGENTS.md'))

if __name__ == '__main__':
    unittest.main()
