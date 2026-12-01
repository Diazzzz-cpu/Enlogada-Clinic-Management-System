---
name: enlogada-ui
description: Use for any change to an Enlogada screen, dialog, label, colour or layout (frontend/src, frontend/src/index.css). The project's tokens, primitives, phone rules, wording rules and the checks a UI change must pass before it is done. The reasons are in CLAUDE.md under "UI conventions"; this is the short form.
---

# Enlogada UI

Use this before writing or changing anything a person sees in `frontend/`: a screen, a dialog, a label, a
toast, a colour, a table. It is the short form of CLAUDE.md "UI conventions" and [1.181.0]; when a rule here
seems wrong, CLAUDE.md has the reason, and the reason wins.

## Tokens (frontend/src/index.css decides everything visual)

- **One neutral ramp.** `gray-*` is remapped onto `slate-*`; use either. Hairlines are `border-line`
  (`#e6ebf1`), never `border-gray-100`.
- **Brand from the `brand-*` ramp**, never `bg-[#769046]/10` or another arbitrary opacity.
- **Shadow means "this floats".** Panels are separated by a hairline and the canvas. `shadow-raised` is a hover
  lift, `shadow-float` a dropdown, `shadow-overlay` a dialog. There is no fourth.
- **Radius by size:** `md` badge, `lg` control, `xl` panel, `2xl` dialog or hero.
- **No px font sizes.** Use the ramp: `nano` 9, `micro` 10, `meta` 11, `fine` 12, `note` 13, `sm` 14, `lead` 15,
  `stat` 30. A width that boxes text is in rem. A new non-colour `@theme` token is registered in `lib/utils.js`
  (`extendTailwindMerge`) in the same commit, or `cn()` deletes it.
- **A solid fill is a paired token:** `bg-emphasis text-emphasis-foreground`, `bg-destructive
  text-destructive-foreground`. Never `bg-slate-900 text-white` (dark mode flips the fill, not the ink).
- **`.paper`** on a surface that is white in both themes (a receipt, a letterhead), so its ink stays dark.
- **Rail ink** (`text-rail-ink-*`, `border-rail-line`) on anything dark in both themes (the rail, a hero, a
  navy banner). Themeable ink there goes dark on dark.
- **No colour written into a component** beyond the ramps and tokens. A new colour is a token.

## Primitives (reach for these before writing a `<div>` with a border)

`PageHeader` (opens every screen), `Panel` / `PanelHeader` / `PanelBody` (`flush` for a table),
`Toolbar` (`attached`, `SegmentedFilter`, `ToolbarField`), `Table stack` (cards below 1280 px; a `label` on
every cell, `wide` for a list value), `EmptyState` (`tone="error"` for a failed read), `Sheet` (work beside a
list), `Dialog` / `ConfirmDialog`, `DataBadge` (`variant="queue"` for every ticket), `DateField` with
`RANGE_PRESETS`, `DateTime`, `Button loading` (the label stays), `Pagination` (the count lives here, once),
`ReportDocument` + `printReport` for anything printed.

## Phone rules ([1.181.0], held by phone-layout.spec.js at 320 px)

- Nothing scrolls sideways, not even a box meant to. A row of controls wraps (`flex-wrap`, never
  `flex-shrink-0` on a group of buttons).
- A date range stacks below `sm`: `grid w-full grid-cols-1 gap-1.5 sm:flex sm:w-auto sm:items-center sm:gap-2`.
- A flex row holding a sentence holds ONE span. A segmented control is full width below `sm`.
- A name, price or status is never `truncate`d on a phone. Long words (an email) get `[overflow-wrap:anywhere]`.
- A tray hung from a control near the edge is placed against something full width below `sm`.
- An icon-only button is at least 24 px and `flex-shrink-0`.
- Classes that change with the stacked cards use `xl:` / `max-xl:`, not `lg:`.
- **A refusal is said beside the button that was pressed**, and scrolled into view: an error at the top of a
  long form on a phone reads as a button that did nothing.

## Wording

- Plain words a patient or a cashier uses. Sentence case for every label, heading and button.
- **Name the thing that changed**: "Ana Reyes's record updated", not "Saved". Never "successfully".
- **One name per thing.** A screen is called what its sidebar calls it (heading, breadcrumb, sidebar item).
  Two labels for one thing, or one label for two things, is a bug.
- **A failed read is never an empty state**: "Couldn't load ...", with Try again; a figure that did not load
  reads "—", never 0. A request with no reply may have worked: read it back before saying it failed.
- Say a promise only where the clinic keeps it: "usually", "about" for a result time.
- Labels quoted by the paper (`tests/unit/paperLabels.test.js`) change only with the paper; change the test
  with the label and log old to new.
- Keep every `data-testid`. An accessible name a spec uses changes only if the spec changes with it.

## Finishing checklist for any UI change

1. `npm run check:widths` (servers up) with `WIDTHS=320,360,768,1024,1280`, then `WIDTHS=320,360 FONT=130`:
   0 findings.
2. `npx playwright test tests/e2e/phone-layout.spec.js tests/e2e/text-scale.spec.js`.
3. `npm run lint` (oxlint, `checkFillRoles.js`, `checkContrast.js` in both themes).
4. `python scripts/prose_scan.py frontend/src`: 0.
5. `npx vitest run tests/unit --pool=vmThreads` (includes `paperLabels.test.js`).
6. Look at the screen in light AND dark, at 360 and 1280.
7. Look at it WITH REAL DATA: a priority badge, a long name, an HMO claim. The Desk overflowed 1280 px only
   once a senior patient was in the queue (`frontend/scripts/screenshotScreens.mjs` photographs every screen).
