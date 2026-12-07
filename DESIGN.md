# Albarque Design Notes

Albarque uses a small CSS-variable design system in `src/app/globals.css`. Do not add Tailwind, shadcn/ui, Radix, or another icon library for this UI. `lucide-react` remains the icon set.

## Tokens

- Colors: `--bg`, `--panel`, `--panel-soft`, `--ink`, `--muted`, `--line`, semantic green/blue/amber/red pairs.
- Layout: `--space-*`, `--radius-*`, `--shadow-*`, `--z-*`.
- Density: `[data-density="comfortable|compact"]` on `<html>`. Compact reduces structural page, panel and settings-navigation spacing; keep 44px touch targets and 16px mobile form fields in both modes.
- Type: `--text-*`, `--leading-*`, `--font-body`, `--font-display`, `--font-mono`.
- Motion: `--duration-*`, `--ease-*`, with `prefers-reduced-motion` enforced globally.

Dark mode is controlled by `[data-theme="dark"]` on `<html>`. `ThemeInitScript` sets the theme before hydration to avoid a flash of the wrong theme.

## App Shell

Authenticated routes use:

1. `AuthSessionGate`
2. `ManagerWorkspaceProvider`
3. `AppShell`
4. thin route pages under `src/app/(app)`

Route surfaces should use live workspace state through `useManagerWorkspace()`. Mock/sample data belongs only in `/mockups`, tests, and capture fixtures.

## Primitives

Prefer the existing primitives and `om-*` CSS hooks:

- `EmptyState`
- `Banner`
- `StatusBadge`
- `PriorityBadge`
- `Skeleton`
- `ConfirmDialog`
- `om-button`, `om-card`, `om-field`, `om-input`, `om-select`, `om-textarea`
- `om-settings-group` joins related settings cards with internal dividers; `om-settings-choice` separates choices within one panel.
- `ActionMenu` for secondary page/row actions; do not introduce a separate menu primitive for the same behavior.

## Accessibility

- Keep body and muted text at 4.5:1 contrast or better in light and dark themes.
- Preserve the `.chat-thread` and `<article class="message">` chat DOM contract.
- Icon-only buttons need accessible labels.
- Drawer and confirm dialogs must close with Escape and return focus.
- Mobile at `393x851` must avoid horizontal scroll and composer/nav overlap.
