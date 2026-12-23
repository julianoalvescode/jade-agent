# Cost, cardinality and sampling

## Cardinality

- Every distinct combination of metric name and label values is one time series. Series count is the product of label value counts, not the sum: method (4) x status (5) x route (100) is already 2,000 series per metric; histograms multiply this by the bucket count plus sum and count.
- Allowed metric labels: bounded and known at design time (route template, method, status class, outcome, dependency, region, version). Forbidden: user id, session id, email, order id, request id, trace id, raw URL or path, query string, exception message, timestamps, free text.
- Unbounded detail belongs in traces (attributes) or logs (fields), where cost is per event and sampling applies.
- Before adding a label: list its possible values and a worst-case count. If you cannot bound it, do not add it.
- Dynamic metric names (`orders_` + tenant) are the same bug as a label; use a label with a bounded set or none.
- Create meters once. Building a meter with new tag values on every call leaks memory in the client registry.
- Review signal: a PR that adds a label from request data, or loops over a collection to create metrics, needs a bound or a rewrite.
- Prove: unit test asserting the number of meters/series after N calls with different ids is constant; or `/metrics` output after varied requests shows only template routes.

## Log cost

- Volume is the driver: avoid per-item logs in loops, per-request `INFO` on hot paths and logging payloads. Summarize (count, duration) per batch.
- Do not log health checks or metrics scrapes.
- Keep `DEBUG` off in production configs; if the repo has a runtime level switch, document it in the runbook.
- Retention and access are infrastructure decisions; propose, do not change.

## Trace sampling

| Mode | Where | Good for | Limit |
| --- | --- | --- | --- |
| Head | SDK, decided at trace start, propagated downstream | Cheap, predictable volume; use parent-based so a trace is kept or dropped as a whole | Decides before the outcome is known, so it can drop the error trace |
| Tail | Collector, decided after the trace finishes | Keep all errors and slow traces, sample the rest | Needs buffering and all spans of a trace routed to one collector instance; adds memory and latency |

Rules for code changes:

- Sampling is configuration. Do not change sampling rates, collector pipelines or exporters without a request. Local and test configs may use 100%.
- Never derive SLO numbers or alert rates from sampled traces; use metrics, which are not sampled. If metrics come from spans (span-metrics), they must be computed before sampling.
- Keep error and high-latency traces: if tail sampling is available, propose policies "status is error", "latency above threshold", plus a probabilistic baseline.
- Do not sample out logs that carry `ERROR`. Sampling info logs is acceptable only with the project's approval and a field recording the sample rate.
- Browser: sample page views and clicks, keep errors and Web Vitals at a rate that still gives enough samples per route for p75.

## Telemetry pipeline hygiene (propose, do not apply)

- Collector: batch processor, memory limiter and an attribute/redaction processor to drop sensitive keys; one pipeline per signal; export errors must not block the app.
- Resource attributes set once (`service.name`, `service.version`, `deployment.environment.name`) in SDK config.
- Export failure must degrade silently with a bounded queue; instrumentation must never throw into business code.
