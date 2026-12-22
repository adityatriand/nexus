# UI design

Goal: a clean, consistent interface that looks designed, not like default browser controls.

## Start from the project
- Before writing UI, read the project's design tokens and components: Tailwind config or CSS variables, `components/ui/`, an existing page that looks right. Reuse them.
- Never add a second style system, a new UI library, or raw hex colors in components. Use the tokens.
- Match the surrounding screens: same radius, shadow, border, and control height.

## Layout and spacing
- Spacing on a 4px scale: 4, 8, 12, 16, 24, 32, 48. Pick one gap per group; more space between groups than inside them.
- Line things up: one left edge per column, controls in a row share one height (36px is a good default) and are vertically centred on the same line. A label above an input never pushes the buttons beside it off-centre.
- Separate sections with space first, then a subtle border. At most one level of card; no card inside a card.
- Text blocks max 65–75 characters wide.
- Works at 360px wide: no horizontal scroll, columns stack under ~640px, long text truncates with a tooltip or wraps.

## Hierarchy and type
- One primary action per view (filled button). Secondary actions outline or ghost. Destructive actions red and confirmed.
- Two or three font sizes per screen (for example 12 / 14 / 18). Use weight and colour for emphasis before size.
- Sentence case for labels and buttons. Short labels: "Add key", not "Click here to add a new API key".
- Secondary text in the muted colour, contrast at least 4.5:1.

## Colour
- Neutral surfaces plus one accent for primary actions, selection and focus.
- Success / warning / danger colours only for status, never for decoration.
- Follow the project's dark mode if it has one; check both themes.

## Components and states
- Use the project's components (Button, Input, Select, Dialog, Popover, Tooltip) instead of native `<select>`, `alert()`, `confirm()`, or unstyled `<button>`.
- Every interactive element has hover, visible focus ring, active, disabled, and loading states.
- Every list or panel has an empty state (one line of help plus an action), a loading state, and an error state with the reason.
- Icons from the project's icon set, 16px next to 14px text, aligned with the text; icon-only buttons get an `aria-label` and a tooltip.
- Forms: label above the field, help or error text below it, errors say what to do.

## Accessibility
- Real `<button>` and `<a>` elements, a label for every input, keyboard reachable in a sensible order, visible focus.
- Respect `prefers-reduced-motion`.

## Motion
- 150–200ms ease-out for hover, open and close. No animation on first content load.

## Before you finish
Check alignment, spacing on the scale, one primary action, all states present, and nothing that looks like default browser styling. Say which existing components and tokens you reused.
