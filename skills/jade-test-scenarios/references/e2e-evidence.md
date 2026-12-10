# E2E full journeys with evidence (Playwright)

Patterns for turning a scenario matrix row into a full-journey E2E test with
screenshots, video and trace. Adapt names, fixtures and selectors to the
project; reuse what already exists. For general Playwright practice, load
`playwright-best-practices`.

## Enable evidence for a spec, not for the whole suite

```ts
import { test, expect } from '@playwright/test';

test.use({
  video: 'on',
  trace: 'on',
  screenshot: 'on',
});
```

If the project already has an evidence project in `playwright.config`, run it
instead (`npx playwright test --project=<evidence-project>`). Without one, the
`test.use` above keeps the default config untouched. Ask before adding a new
project to the shared config.

## One scenario = one journey with steps

```ts
const SENSITIVE = (page) => [
  page.getByLabel('Card number'),
  page.getByTestId('customer-email'),
  page.getByTestId('customer-document'),
];

async function evidence(page, testInfo, name) {
  await testInfo.attach(name, {
    body: await page.screenshot({ fullPage: true, mask: SENSITIVE(page) }),
    contentType: 'image/png',
  });
}

test('S3 declined card then retry pays the order once', async ({ page }, testInfo) => {
  await test.step('Given a merchant on the checkout', async () => {
    await page.goto('/checkout');
    await expect(page.getByRole('heading', { name: 'Checkout' })).toBeVisible();
    await evidence(page, testInfo, 'S3-01-checkout');
  });

  await test.step('When the card is declined', async () => {
    await page.getByLabel('Card number').fill('4000 0000 0000 0002');
    await page.getByRole('button', { name: 'Pay' }).click();
    await expect(page.getByRole('alert')).toContainText('declined');
    await evidence(page, testInfo, 'S3-02-declined');
  });

  await test.step('And retried with another card', async () => {
    await page.getByLabel('Card number').fill('4242 4242 4242 4242');
    await page.getByRole('button', { name: 'Pay' }).click();
    await expect(page.getByText('Payment confirmed')).toBeVisible();
    await evidence(page, testInfo, 'S3-03-confirmed');
  });

  await test.step('Then the order shows PAID once in the list', async () => {
    await page.goto('/orders');
    await expect(page.getByRole('row', { name: /PAID/ })).toHaveCount(1);
    await evidence(page, testInfo, 'S3-04-orders-paid');
  });
});
```

The card numbers above are public test numbers from payment sandboxes, not real
PANs. Use only the sandbox values the project's provider documents.

## Failure branches in the same journey

Force server failures at the network boundary instead of waiting for them:

```ts
await page.route('**/api/payments', (route) =>
  route.fulfill({ status: 503, body: JSON.stringify({ code: 'UNAVAILABLE' }) }));
```

Assert the user-facing state (message, retry button, no duplicate order) and
capture evidence for that step. Remove the route before the recovery step with
`page.unroute`.

## Visual regression (optional)

Only when the project already keeps baselines:

```ts
await expect(page).toHaveScreenshot('S3-03-confirmed.png', { mask: SENSITIVE(page) });
```

Do not create a baseline from an unreviewed screen. Updating baselines
(`--update-snapshots`) needs the user's agreement.

## Where the evidence lands

| Artifact | Default location | How to open |
| --- | --- | --- |
| Step screenshots | attached to the test, in `playwright-report/` | `npx playwright show-report` |
| Video (`.webm`) | `test-results/<test>/video.webm` | report or any player |
| Trace (`.zip`) | `test-results/<test>/trace.zip` | `npx playwright show-trace <file>` |

Copy the paths into the matrix `Evidence` column. Keep the files local, in a
private repository or as a CI artifact with restricted access; never publish
them to public storage. Make sure `test-results/` and `playwright-report/` are
ignored by Git unless the team decided to version evidence.

## PDF report

```bash
PLAYWRIGHT_JSON_OUTPUT_NAME=test-results/results.json npx playwright test --reporter=list,json
node <skill-dir>/scripts/test-report.mjs   --results test-results/results.json   --matrix test-results/scenarios.json   --out test-results/test-report.pdf   --project "<name>" --commit "$(git rev-parse --short HEAD)"
```

`<skill-dir>` is where the skill is installed (`.claude/skills/jade-test-scenarios`
or `.agents/skills/jade-test-scenarios`). Screenshots attached with
`testInfo.attach` (body) and automatic ones (path) both appear inline. Videos and
traces become PDF attachments named `<ID>-<project>-video.webm` and
`<ID>-<project>-trace.zip`.

## Checklist per E2E scenario

- Journey runs from entry point to the final state visible to the user.
- Each Given/When/Then is a `test.step` with assertions before the screenshot.
- Screenshot per step, video and trace attached; names start with the scenario ID.
- Sensitive fields masked; no real credentials on screen.
- No fixed waits; independent data per test; passes on a rerun.
- PDF report generated at the end and listed in the gate evidence.
