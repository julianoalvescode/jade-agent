# Accessibility: WCAG 2.2 AA and ARIA patterns

WCAG 2.2 (W3C Recommendation, October 2023) keeps all 2.1 criteria except 4.1.1 Parsing, which was removed, and adds the rows below.

## New in 2.2 (Level A/AA)

| SC | Rule an agent can check | Evidence |
| --- | --- | --- |
| 2.4.11 Focus Not Obscured (Minimum), AA | A focused element is not entirely hidden by sticky headers, footers, chat widgets or banners. Use `scroll-padding-top/bottom` equal to the sticky height | Keyboard walk with screenshot at the sticky element |
| 2.5.7 Dragging Movements, AA | Every drag (reorder, slider, map, upload area) has a single-pointer alternative: buttons, click-to-move, a file input | Code: alternative control exists; walk |
| 2.5.8 Target Size (Minimum), AA | Pointer targets at least 24x24 CSS px, or enough spacing so a 24 px circle centered on each does not hit a neighbor. Inline text links and browser-default controls are exempt. Aim for 44 px on touch-first screens | Computed size from DevTools or CSS |
| 3.2.6 Consistent Help, A | Help, contact or support entry appears in the same relative place across pages | Compare layouts |
| 3.3.7 Redundant Entry, A | Do not ask again in the same process for data already given; prefill or offer selection. Exceptions: security re-entry, essential, no longer valid | Flow review |
| 3.3.8 Accessible Authentication (Minimum), AA | No cognitive test to log in (remembering a password, solving a puzzle, transcribing) unless an alternative exists. Allow paste and password managers: no `autocomplete="off"` on credentials, no blocking `onpaste`. Use `autocomplete="username"`, `current-password`, `one-time-code` | Code and manual paste test |
| 2.4.13 Focus Appearance, AAA | Not required. Still prefer a 2 px focus outline with 3:1 contrast against its surroundings | Visual |

## Core 2.1/2.2 AA checks that most often fail

| SC | Rule |
| --- | --- |
| 1.1.1 | Informative images have text alternatives; decorative ones use `alt=""` |
| 1.3.1 / 4.1.2 | Structure and names in markup: headings in order, lists, `th scope`, `label for`, name/role/value on custom controls |
| 1.3.5 | Personal data inputs carry the right `autocomplete` token |
| 1.4.3 | Text contrast at least 4.5:1 (3:1 for large text) |
| 1.4.10 | No two-dimensional scrolling at 320 CSS px width or 400% zoom (data tables and maps excepted) |
| 1.4.11 | UI component boundaries and focus indicators, and meaningful graphics: 3:1 |
| 1.4.12 | Layout survives larger text spacing; no fixed heights that clip text |
| 1.4.13 | Hover or focus popups can be dismissed, hovered and persist |
| 2.1.1 / 2.1.2 | All functions work by keyboard; no trap |
| 2.4.3 / 2.4.7 | Logical focus order; visible focus (never `outline: none` without a replacement) |
| 2.4.1 / 2.4.2 / 2.4.6 | Skip link or landmarks, unique page title, descriptive headings and labels |
| 3.3.1 / 3.3.3 | Errors identified in text and a correction suggested |
| 3.3.2 | Labels or instructions for inputs; placeholder is not a label |
| 3.3.4 | Legal, financial or data-deleting actions are reversible, checked or confirmed |
| 4.1.3 | Status messages (saved, N results, error) are announced without moving focus: `role="status"`, `aria-live="polite"`, or `role="alert"` for errors |

## ARIA rules

1. Native HTML first. A `div` with `role="button"` needs name, Enter and Space handling and focus; a `button` gives all of it.
2. Do not change native semantics (`<h2 role="tab">`). Do not use `aria-hidden` on focusable elements.
3. Every ARIA role needs its required states, properties and the APG keyboard model. A half-implemented widget is worse than none.
4. The accessible name matches the visible label (SC 2.5.3 Label in Name).
5. Icons-only buttons have `aria-label` or visually hidden text.
6. Prefer an existing accessible library already in the project (for example Radix, React Aria, Headless UI) over hand-built widgets. Do not add one without a request.

## APG patterns most used (verify against the APG page)

| Widget | Keyboard and ARIA essentials |
| --- | --- |
| Modal dialog | `role="dialog"` (or `alertdialog` for confirmations), `aria-modal="true"`, `aria-labelledby`; focus moves in, Tab cycles inside, Esc closes, focus returns to the trigger. A native `<dialog>` with `showModal()` covers most of it |
| Tabs | `tablist`/`tab`/`tabpanel`; arrows move between tabs, Tab enters the panel; `aria-selected`, `aria-controls` |
| Menu button / menu | Button with `aria-haspopup`, `aria-expanded`; arrows move, Esc closes and returns focus. Use only for action menus, not site navigation |
| Combobox / listbox | `aria-expanded`, `aria-controls`, `aria-activedescendant`; Down opens, Esc closes, Enter selects |
| Accordion / disclosure | Button with `aria-expanded` controlling a region |
| Grid / data grid | Use only for interactive cells with arrow-key navigation. A read-only table stays a `table` |
| Toast / alert | `role="status"` or `role="alert"`; do not auto-dismiss messages the user must read; give a way to pause or reach it |

## Reading order of checks

Automated scan first (fast, catches about a third of issues), then the keyboard walk, then the zoom/reflow check, then a screen reader spot check when the surface is high risk. If no screen reader is available, mark it `NOT RUN` and name the risk.
