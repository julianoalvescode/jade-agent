# Blameless postmortem

Goals: document the incident, understand the contributing causes, and put effective preventive actions in place. Describe how the system and process allowed the failure. Do not name individuals as the cause; "human error" is a starting question ("what made this error easy and undetected?"), not a root cause.

Use the project's own template when one exists. Otherwise use the template below.

## How Jade fills it from evidence

1. Collect: incident ticket and comments, chat export if provided, deploy and commit history around the window, log excerpts, alert history, dashboard exports.
2. Build the timeline in UTC from timestamped sources only. Each row has a source. Mark gaps as `unknown`; never fill a gap with a guess.
3. Quantify impact from data: duration, error rate or failed requests, affected users or tenants, money or data effects. If not measurable from the evidence, write `not measured`.
4. Separate trigger (what started it), root cause or causes (what made it possible), and contributing factors (what made it worse or longer: detection, response, design).
5. Ask "why" until you reach a system, process or design condition that can be changed. Stop at changeable conditions, not at a person.
6. Write actions that are specific, owned and verifiable. Prefer actions that remove the failure class over actions that tell people to be careful.
7. Mark everything unproven as `hypothesis`. Leave owner and dates as `TBD` when the evidence does not state them.
8. Mask secrets and personal data. Do not paste raw tokens, emails, IPs of individuals or full payloads.

State per section when the evidence is missing: `NOT RUN` for analysis you did not perform, `BLOCKED` when a source is not reachable.

## Template

```markdown
# Postmortem: <short title>

| Field | Value |
| --- | --- |
| Incident ID / ticket | |
| Date and time window (UTC) | start - end (duration) |
| Severity | SEV-N |
| Status | Draft / In review / Final |
| Authors / reviewers | roles, not blame |
| Services affected | |
| Evidence sources | ticket, logs, commits, dashboards (links) |

## Summary
Two to four sentences: what happened, who was affected, how long, how it was fixed.

## Impact
- Users or tenants affected:
- Duration of user impact:
- Failed requests or error rate:
- Business effect (money, data, SLA/SLO budget consumed):
- Data loss or exposure: yes / no / not determined

## Detection
- How it was detected (alert, user report, internal) and when, versus when it began:
- Time to detect:

## Timeline (UTC)
| Time | Event | Source |
| --- | --- | --- |
| hh:mm | Change deployed / condition began | commit, deploy log |
| hh:mm | First symptom or alert | alert id |
| hh:mm | Incident declared; IC named | ticket |
| hh:mm | Mitigation applied | ticket, command log |
| hh:mm | Impact ended | dashboard |
| hh:mm | Incident closed | ticket |

## Trigger
What event started the failure (deploy, config change, traffic spike, dependency failure).

## Root cause and contributing factors
- Root cause(s): the system conditions that allowed the trigger to cause impact.
- Contributing factors: slow detection, missing alert, unclear runbook, missing limit or timeout, risky release timing, and so on.
- Evidence for each: link or excerpt.

## Response
- What worked:
- What did not work:
- Where we were lucky:

## Resolution and recovery
What stopped the impact, and how recovery was verified.

## Action items
| ID | Action | Type | Priority | Owner | Due | Verification |
| --- | --- | --- | --- | --- | --- | --- |
| A1 | | Prevent / Detect / Mitigate / Process | P0-P2 | TBD | TBD | test, alert or drill that proves it |

Types: prevent (remove the cause), detect (find it sooner), mitigate (reduce the impact or speed up recovery), process (communication, runbook, ownership).

## Lessons learned
What we learned about the system, the process and the assumptions that proved wrong.

## Open questions
Unknowns that need more data, and who can answer.

## Appendix
Key logs (masked), graphs, related tickets, earlier similar incidents.
```

## Quality checks before marking final

- [ ] Every timeline row has a UTC time and a source.
- [ ] Impact has numbers or an explicit `not measured`.
- [ ] No individual is named as the cause; no "should have" language about people.
- [ ] Root cause is a changeable system condition, supported by evidence.
- [ ] Each action has an owner or `TBD`, a priority, and a way to verify it is done.
- [ ] At least one action addresses detection or recovery time, not only prevention.
- [ ] Similar past incidents were searched (`jade-memory`, tickets) and linked.
- [ ] Secrets and personal data are masked.
- [ ] The review state is honest: draft by Jade, reviewed by a human before sharing.

## Follow-up

- Actions go in the team's tracker, with the ticket linked in the postmortem. Jade creates tickets only when asked.
- Record the durable lesson in `jade-memory` when the user confirms it.
- When one incident consumed a large part of the error budget, apply the project's error budget policy (see [targets-and-budgets.md](targets-and-budgets.md)).
