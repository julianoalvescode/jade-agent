# Content, forms and dense tables

## Content checklist (UX writing)

| Item | Rule |
| --- | --- |
| Source | Copy comes from the U.S. text. Without it, take Figma copy and mark `from Figma`. Do not write new product copy silently: propose it and mark `proposed` |
| Language | Match the product's language and locale; keep one term per concept across the screen (do not alternate Delete/Remove/Discard) |
| Buttons | Verb plus object ("Save changes", "Delete invoice"); not "OK", "Submit", "Click here" for important actions |
| Links | Meaningful out of context; no bare "here" or "more" |
| Labels | Visible, short, persistent label above or beside the field; placeholder only as an example |
| Titles | Say what the view is or what the dialog does |
| Tone | Plain, neutral, active voice; no jargon, internal codes, or humor in errors |
| Numbers and dates | Locale format, units, currency, time zone when it matters; right-align numbers in tables |
| Truncation | Truncate with a way to see the full value (tooltip is not enough for touch; use expandable or detail view) |
| Hardcoded text | Use the project's i18n mechanism if one exists; no concatenated sentence fragments |

## Message patterns

| Type | Contents |
| --- | --- |
| Field error | What is wrong, the rule, an example or fix: "Enter a date as DD/MM/YYYY." Near the field, linked with `aria-describedby`, and `aria-invalid="true"` |
| Form-level error | Summary at the top with links to each field; focus moves to it after submit |
| System error | What failed, whether the user's work is saved, what to do next (retry, contact), an error id for support if available. No stack traces, SQL or raw codes in the UI |
| Success | Say what happened to which object; do not rely on color only |
| Empty state (first use) | What this area is for, one primary action to fill it |
| Empty state (no results) | Say so, show the active filters, offer to clear them |
| Empty state (no permission) | Say access is missing and who can grant it; do not show a broken or blank screen |
| Loading | Skeleton or spinner with context for waits over about 1 s; progress when length is known; keep layout stable |
| Confirmation | Names the object and the consequence; the action button repeats the verb ("Delete 3 invoices"); Cancel is easy and the destructive button is not the default focus |

Error text must not blame the user ("You entered an invalid ..."), must not use only "Error" or "Something went wrong" without a next step, and must not clear what the user typed.

## Forms

| Area | Rule |
| --- | --- |
| Structure | One column by default; group related fields with `fieldset`/`legend`; order follows the task, not the database |
| Labels and help | `label for`; hint text linked with `aria-describedby`; mark optional rather than required when most fields are required, or follow the project's convention |
| Input types | Right `type`, `inputmode`, `autocomplete` (SC 1.3.5); native pickers when they fit; no input masks that fight paste |
| Validation | Validate on blur or submit, not on every keystroke; clear the error when fixed; keep entered values after failure. Inline validation when a rule is knowable at the field level |
| Submit | Button stays enabled and reports errors, or is disabled with a visible reason; prevent double submit with a pending state; confirm success |
| Long forms | Save progress or warn before leaving with unsaved changes; do not ask again for known data (SC 3.3.7) |
| Auth | Allow paste and password managers; show-password toggle; no memory or puzzle test without an alternative (SC 3.3.8) |
| Destructive | Confirmation or undo (SC 3.3.4 for legal, financial or data actions) |
| Authorization | UI hiding is not security: the server still enforces permissions |

## Dense enterprise tables

| Area | Rule |
| --- | --- |
| Semantics | Real `table`, `caption` or accessible name, `th` with `scope`; use `aria-sort` on the sorted header. Do not use `grid` unless cells are interactive with arrow-key navigation |
| Layout | Identifier column first and pinned when scrolling sideways; header stays visible; numbers right-aligned with tabular figures; consistent density option (compact/comfortable) if the system has one |
| Sort and filter | Show the current sort and the active filters as removable chips; sensible default sort; filters near the data; state kept in the URL when the project does this |
| Data volume | Server-side pagination, sorting and filtering for large sets; show total and page range; virtualize only with evidence of need; keep the focus stable after reload |
| Selection and bulk | Row checkbox with an accessible name that includes the row identity; select-all scope is explicit (this page or all N); bulk actions confirm with counts |
| Row actions | Visible primary action; secondary in a menu button with an accessible name; targets at least 24 px |
| States | Loading skeleton rows, empty (first use and no results), error with retry, partial data; keep headers and filters visible in each |
| Responsive | Allow horizontal scroll inside a labelled region with keyboard access (`tabindex="0"`, `role="region"`, `aria-label`) or collapse to cards with the same data; do not hide key columns silently |
| Export and copy | Export respects active filters and states the row count |
| Columns | Truncated values reveal the full value; dates and money formatted by locale; sticky layers do not hide focused cells (SC 2.4.11) |
