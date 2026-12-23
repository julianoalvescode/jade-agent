# Design system, states, motion and color modes

## Tokens and components

| Rule | Check |
| --- | --- |
| Use the project's tokens (color, spacing, type, radius, shadow, motion). No raw hex, px or ms where a token exists | Grep the diff for literals |
| Use semantic tokens (`color.text.danger`) in components, not raw palette values (`red.500`) | Token names in the diff |
| Reuse a component before creating one; extend by props or variants, not copies | Search the component folder |
| A missing token is reported as a gap and the nearest token is used. Do not create a token file or tool without a request | Deviation log |
| If the project stores tokens as JSON, follow its current format. The Design Tokens Community Group format (2025.10, a Community Group report, not a W3C standard) uses `$value`, `$type`, `$description`, groups, and `{group.token}` aliases. Do not migrate a project to it unasked | `NOTES`: format found |
| Figma variables map to project tokens through the existing naming; record each unmapped value | Figma-to-token map |
| Keep light and dark values in the token layer (theme or mode), not in component conditionals | Diff |

## Interaction states

Every interactive element defines these, using the component's existing styles:

| State | Check |
| --- | --- |
| Default, hover, active/pressed | Distinct; hover is never the only cue (touch has none) |
| Focus-visible | Visible 2 px or equivalent indicator, 3:1 contrast, not clipped by `overflow: hidden`, not hidden by sticky UI |
| Disabled | Not focusable only when truly unavailable; explain why when it is not obvious; text still readable. Prefer `aria-disabled` when the reason must be discoverable |
| Loading/pending | Spinner or label change; control blocked against double action; `aria-busy` on the region when useful |
| Error | Border plus icon plus text, not color only |
| Selected/checked/expanded | Exposed in markup (`aria-selected`, `aria-checked`, `aria-expanded`), not only in CSS |
| Read-only | Looks different from disabled; stays focusable |

Data views also define: loading, empty (first use, no results, no permission), error with retry, partial data, long text, many items, one item.

## Motion

| Rule | Check |
| --- | --- |
| Motion has a purpose: show status, relation or change. Remove decorative motion | Review |
| Honor `prefers-reduced-motion: reduce` in CSS and in JS animation code: replace movement (slide, parallax, zoom, spin) with an instant change or a short fade (SC 2.3.3, technique C39) | Grep for `animation`, `transition`, motion libs; check the media query |
| Short durations for UI feedback (about 100-300 ms); no flashing more than 3 times per second (SC 2.3.1) | Values in code |
| Auto-moving, blinking or scrolling content over 5 s has pause, stop or hide (SC 2.2.2) | Code |
| Animate `transform` and `opacity`, not layout properties; avoid layout shift | Code; CLS if measured |
| Loading and progress cues must also work without animation | Reduced-motion screenshot |

## Dark mode, contrast and zoom

| Rule | Check |
| --- | --- |
| Support `prefers-color-scheme` if the project has themes; use theme tokens, not inverted filters | Diff |
| Check contrast per theme: text 4.5:1, large text 3:1, UI parts and focus 3:1 | Ratios per theme |
| Do not use pure white on pure black for body text if the system avoids it; follow the project's palette | Tokens |
| Elevation in dark mode uses surface tone, not only shadow | Visual |
| Images, charts and logos with transparent or dark parts are checked on both backgrounds | Screenshots in both themes |
| Support forced colors: keep borders on controls and do not rely on background color alone | Visual in forced-colors mode when feasible |
| Text resizes to 200% without clipping; layout reflows at 320 CSS px; do not use `user-scalable=no` or `maximum-scale` | Walk at 200% zoom |
| Use relative units (`rem`, `em`) for type and line height; avoid fixed-height text containers | Diff |

## Responsive and content resilience

- Test at about 360, 768 and 1280 px, plus the project's breakpoints.
- Long names, long translations, empty values, large numbers, right-to-left text if the product supports it.
- Touch targets at least 24 px (AA) and about 44 px on touch-first views, with spacing between neighbors.
- Sticky and fixed elements never cover the focused element or the primary action.
