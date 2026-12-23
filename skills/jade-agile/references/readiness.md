# Readiness check and questions for the PO

## 1. Stance

- A story is a placeholder for a conversation. Readiness means the team can finish it in one sprint to the Definition of Done. The Scrum Guide mentions "ready" once: items the team can finish in a sprint are selectable at planning, usually after refinement.
- A Definition of Ready is an optional team aid. Use it to find gaps early. Do not use it to refuse work or bounce tickets back and forth.
- INVEST is a smell test: Independent, Negotiable, Valuable, Estimable, Small, Testable. A failed letter tells what to fix.

## 2. Gather (read only)

1. Ticket: title, description, acceptance criteria, comments, attachments, links, parent, tags, linked bugs and test cases.
2. Design: Figma frame or prototype link. Use `jade-figma-to-code` selective reading; read only the frames the ticket names.
3. Docs: linked pages, with version or date.
4. Code and API: only to check feasibility and contract (`jade-backend-contract`). Code does not override an approved requirement.
5. Record each source with an id, date and excerpt. If one cannot be read, mark that row `BLOCKED`.

## 3. Check table

Mark each row `PASS`, `FAIL`, `BLOCKED`, `NOT RUN` or `N/A`. A `FAIL` needs a gap, conflict or question.

| # | Check | Look for |
| --- | --- | --- |
| 1 | Value (V) | Actor, goal, reason. A story with no "so that" often hides the real need. |
| 2 | Scope (N, S) | In scope and out of scope stated. Words like "etc.", "similar", "as usual", "all" with no list. |
| 3 | Rules | Every rule has a trigger, a condition and an outcome. Limits, units, rounding, dates, time zones, currency, empty values. |
| 4 | States | Loading, empty, error, partial, success, disabled, permission denied, timeout, offline. |
| 5 | Roles | Who can see, create, edit, delete. Per tenant or per resource. |
| 6 | Criteria (T) | Each criterion can be shown true or false by someone else. No "fast", "friendly", "should work". |
| 7 | Figma vs text | Compare per element: field names, labels, order, required marks, masks, validation messages, button text, flow, states, responsive breakpoints. |
| 8 | Conflicts | Two statements that cannot both hold: text vs text, text vs Figma, ticket vs parent, ticket vs linked doc, ticket vs API. |
| 9 | Data and API | Endpoint exists or is planned, fields and types, error codes, pagination, who owns the change, environment availability. |
| 10 | Dependencies (I) | Other tickets, teams, flags, content, legal text, third parties, test data, access. |
| 11 | Size (S, E) | One sprint? More than one sentence of "and"? Unknowns that block estimation. |
| 12 | Non-functional | Security, privacy, audit log, performance target, accessibility, analytics events, i18n. |
| 13 | Done | What evidence proves it: tests, screenshots, demo, approval. |

## 4. Figma vs text method

1. List elements from the text (fields, actions, messages, states).
2. List elements from Figma for the same screens.
3. Diff the lists. Each difference is one of: `text only`, `Figma only`, `different value`, `different behavior`.
4. For each difference, write the two excerpts, name the likely owner (PO for rules, UX for design) and propose a default.
5. Note that a prototype can be a sketch. Ask whether Figma or text is authoritative per item. Do not pick silently.

## 5. Writing questions for the PO

Rules:

- One question = one decision. Closed form when possible ("A or B?").
- Cite the source: ticket field or Figma node, with a short excerpt.
- State the impact if unanswered (what will be assumed, which slice is blocked).
- Offer a default and say it will be used unless corrected.
- Order by impact: scope and money first, copy and polish last.
- Neutral tone. No blame. Same language as the ticket thread.
- Max 7 questions per message. Park the rest.

Template:

```
Q1 [scope] Ticket says "export the list" but not the format. Figma node X shows a CSV icon.
   Options: A) CSV only B) CSV and XLSX. Default: A. Blocks: slice 2.
Q2 [rule] Text says the discount applies "to orders above 100" and criterion 3 says "100 or more".
   Which is correct? Default: 100 or more (criterion 3).
```

Classify each question: `blocking` (cannot start the slice), `assumable` (proceed with default, confirm later), `nice to know`.

## 6. Verdicts

| Verdict | Meaning | Next step |
| --- | --- | --- |
| READY | All rows pass or N/A | Start; propose the order of slices |
| READY WITH ASSUMPTIONS | Only assumable gaps | List assumptions and the person who must confirm |
| NEEDS REFINEMENT | At least one blocking gap or conflict | Send the questions (after the user approves) |
| BLOCKED | A required source is unreadable | Name the source and the access needed |

Do not write the verdict into the ticket unless asked.

## 7. Estimation notes

- Estimate only items the team understands. If a size depends on an unknown, split off a spike with a time box and a question to answer.
- Story points, T-shirt sizes and flow forecasts are team tools. Prefer the team's current practice. When asked, a flow-based view (cycle time percentiles from past items, see [reporting.md](reporting.md)) gives a forecast without sizing each item.
- Many stories of similar size beat one precise estimate. Splitting often removes the need to estimate.
