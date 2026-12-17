# Oyster host pages

These Ladle stories render the production `hostPage()` document, its Caps card,
fonts and artwork. Fixtures use Fernwood Garden Co.; no live sign-in is needed.
The iframe sandbox keeps the documents read-only: scripts and form submission
are disabled. This preserves the server-rendered open-preview card before its
client replaces the page, and the original artwork plates stay visible.

From the repository root, after building Oyster and its dependencies:

```sh
pnpm turbo:run run test:host-card-ratio --filter=@fungi.computer/oyster
```

Turbo builds the workbench before the test consumes its output; the test never
rebuilds shared workspace output. This checks all twelve card-bearing states at
1440 × 900 and 390 × 900 in light and dark, and captures each card in
`.botanical/host-card-shots/`. It checks the actual 63/88 geometry, every text
range, panel separation and all three steps. `measurements.json` records
results.

For interactive inspection:

```sh
node packages/oyster/workbench/prepare-host-pages.mjs
pnpm exec ladle serve --config packages/oyster/.ladle
```

The `desktop-build` story renders the production `desktop-missing` state. The
separate preview frame has no TradingCard.
