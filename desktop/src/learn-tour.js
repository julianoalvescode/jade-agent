'use strict';
// Evidence only (--capture-dir and --tour): Skills > Learned, Memory > You and the "Save to memory?" cards on fixed sample data
// (no engine request for the learned data, nothing is written to the project).

const SKILL_TEXT = (name, desc, steps) => `---\nname: ${name}\ndescription: ${desc}\ntriggers: login, redirect, oauth\nmetadata:\n  origin: jade-learn\n  created: 2026-12-23\n---\n\n# ${desc.split('.')[0]}\n\n## When to use\n- ${desc.split('.')[0]}\n- Drafted from a real session (fix after a failure).\n\n## Steps\n${steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n\n## Watch out\n- tool failed: pytest exit 1\n\n## Before you rely on this\nJade drafted this from one session. Review and edit it; it is not active until you approve it.\n`;

function sample() {
  const a = SKILL_TEXT('login-redirect-loop', 'Fix the login redirect loop after OAuth. Use when the task involves login, redirect, oauth.', ['`read_file` on `src/auth/callback.ts`', '`grep` on `redirectTo`', '`edit_file` on `src/auth/callback.ts`', '`run_command` on `npm test`']);
  const b = SKILL_TEXT('release-notes-from-commits', 'Write release notes from the merged commits. Use when the task involves release, notes, commits.', ['`run_command` on `git log --oneline v2.3..HEAD`', '`read_file` on `CHANGELOG.md`', '`edit_file` on `CHANGELOG.md`']);
  return {
    learned: {
      candidates: [
        { name: 'login-redirect-loop', scope: 'project', description: 'Fix the login redirect loop after OAuth. Use when the task involves login, redirect, oauth.', triggers: 'login, redirect, oauth', created: '2026-12-23', text: a },
        { name: 'release-notes-from-commits', scope: 'project', description: 'Write release notes from the merged commits. Use when the task involves release, notes, commits.', triggers: 'release, notes, commits', created: '2026-12-22', text: b },
      ],
      patches: [
        { id: '0123456789ab', skill: 'jade-frontend', reason: '2 problem(s) while this skill was loaded', created: '2026-12-23', task: 'run tests',
          diff: ['--- a/SKILL.md', '+++ b/SKILL.md', '@@ -41,3 +41,6 @@', ' Run the unit tests before the build.', ' ', '-Use npm ci.', '+Use npm ci.', '+', '+## Learned pitfalls', '+- Seen while using this skill: tool failed: npm test exit 1 (needs NODE_ENV=test)'] },
      ],
      settings: { auto_skills: true, nudge_every: 5 },
    },
    profile: { language: 'pt-BR', style: 'short, direct answers', tools: ['pnpm', 'gh'], notes: ['Never add emojis to commit messages'] },
    suggestions: [
      { id: 'a1', kind: 'decision', title: 'Use SQLite for the local cache', body: 'Stdlib only, no new dependency. Decided while fixing the cache bug.' },
      { id: 'a2', kind: 'lesson', title: 'Lesson: run the tests with NODE_ENV=test', body: 'Problem: npm test failed with exit 1 until NODE_ENV=test was set. The task finished after that.' },
      { id: 'a3', kind: 'preference', title: 'Reply in Portuguese', body: 'You write in Portuguese.', field: 'language', value: 'pt-BR' },
    ],
  };
}

async function tourLearn({ js, until, shot, sleep, record }) {
  const fail = (m) => record('learn: ' + m);
  try {
    const d = sample();
    await js(`window.jadeApp.learn.demo(${JSON.stringify({ learned: d.learned, profile: d.profile })})`);
    // Skills > Learned
    await js("window.jadeApp.openPage('skills')");
    if (!(await until("!!document.getElementById('skills-tab-learned')", 20000))) { fail('the Learned tab did not appear'); return; }
    await js("document.getElementById('skills-tab-learned').click()");
    if (!(await until("document.querySelectorAll('.learn-cand').length === 3", 5000))) { fail('the cards did not draw'); return; }
    await js("document.querySelector('.learn-cand .link-btn').click()"); // show the first SKILL.md
    await js("document.getElementById('page-host').scrollTop = 0");
    await shot('learn-candidates');
    // Memory > You
    await js("window.jadeApp.openPage('memory')");
    if (!(await until("!!document.getElementById('you-language') && document.getElementById('you-language').value === 'pt-BR'", 8000))) fail('the profile did not fill');
    await shot('learn-you');
    await js("window.jadeApp.closePage()");
    // the chat: three "Save to memory?" cards
    await js(`window.jadeApp.handleEvent(${JSON.stringify({ event: 'memory_suggest', suggestions: d.suggestions, final: false })})`);
    if (!(await until("document.querySelectorAll('.learn-card').length >= 3", 3000))) fail('the memory cards did not appear');
    await js("document.querySelectorAll('.learn-card .btn')[1].click()"); // Edit on the first card
    await js("document.querySelector('.learn-card').scrollIntoView({ block: 'start' })");
    await shot('learn-memory-nudge');
  } catch (e) { fail(e && e.message); } finally {
    await js("window.jadeApp.learn.demo(null); document.querySelectorAll('.learn-card').forEach((c) => c.remove()); window.jadeApp.closePage()").catch(() => {});
  }
}

module.exports = { tourLearn, sample };
