# UX review routine

## 1. Heuristic checklist (Nielsen's 10, applied to code and screens)

| Heuristic | Check in this change |
| --- | --- |
| 1 Visibility of system status | Loading indicator for waits over about 1 s; save/submit feedback; current page/step/filter shown; disabled buttons explain why |
| 2 Match with the real world | Labels use the user's words from the U.S., not field names, enums or codes |
| 3 User control and freedom | Cancel, back, undo or close on every flow; Esc closes overlays; no trap |
| 4 Consistency and standards | Same action has the same label, icon, position and component across screens; platform conventions kept |
| 5 Error prevention | Constraints, sensible defaults, confirm before destructive actions, input masks only when they do not block paste |
| 6 Recognition over recall | Options visible; recent or default values; no code to remember; help next to the field |
| 7 Flexibility and efficiency | Keyboard shortcuts or bulk actions for frequent expert tasks; saved filters in dense apps |
| 8 Aesthetic and minimalist design | One primary action per view; no decorative noise; visible hierarchy |
| 9 Recover from errors | Plain-language message, cause, next step; user input kept after an error |
| 10 Help and documentation | Short contextual help for complex fields; link to details, not a wall of text |

Source: NN/g 10 usability heuristics (updated names and descriptions).

## 2. Severity

Rate each finding on three factors, then pick the S-score in [SKILL.md](../SKILL.md):

| Factor | Question |
| --- | --- |
| Frequency | Does it occur on the main path or an edge case? |
| Impact | Is it easy or hard to overcome? Does it lose data or money? |
| Persistence | Does it bother users every time, or only the first time? |

A finding without evidence is a hypothesis: label it `unverified` and do not score above S2.

## 3. Evidence

| Type | How to capture | Rules |
| --- | --- | --- |
| Screenshot | One per state (default, loading, empty, error, success, disabled) at desktop and a narrow width (about 360-390 px) | Store under the path the project or user names; mask personal and secret data; name files `<screen>-<state>-<width>.png` |
| Keyboard walk | Table of `step | keys | focus lands on | result` | Include the focus order, the visible indicator and every overlay open/close |
| Zoom/reflow | 200% zoom and 320 CSS px width | Note clipped, overlapping or horizontally scrolling content |
| Contrast | Tool output or ratio computed from token values | Text 4.5:1, large text and UI parts 3:1 |
| Code | `file:line` | Quote at most a short line |

Screenshots and videos from another commit do not prove the current diff. After a code change, redo the affected captures.
If no browser or runnable app exists, the rendered and keyboard rows are `BLOCKED` or `NOT RUN`. Never write what a screen "should" look like as if it were seen.

## 4. Keyboard walk script

1. Load the screen. Press Tab from the top: note the first stop, whether a skip link exists, and the order versus the visual order.
2. Reach every control and link. Each shows a visible focus indicator and none sits under a sticky header, banner or cookie bar.
3. Operate each control: Enter on buttons and links, Space on buttons and checkboxes, arrows inside composite widgets (tabs, menus, radio groups, listbox, grid), Esc on overlays.
4. Open each overlay: focus moves inside, Tab stays inside a modal, Esc closes, focus returns to the trigger.
5. Submit with errors: focus goes to the error summary or the first invalid field, and the message is announced (live region or focus move).
6. Check there is a pointer alternative to every drag, and a non-timed way to finish each step.

## 5. Report template

```
UX review: <scope>   Routine: light|standard|full   Evidence: <paths>
Findings (highest first)
| ID | S | Heuristic/WCAG | Where (file:line, screen) | Problem | Fix | Evidence |
Deviation log (U.S. vs Figma)
| Item | U.S. says | Figma shows | Decision | Reason |
Criterion matrix
| Criterion | Implementation | Evidence | State (PASS/FAIL/BLOCKED/NOT RUN/N/A) |
Not checked: <list and why>
```

Result words follow `frontend-quality-gate`: `READY`, `READY WITH CAVEATS`, `NOT READY`.
