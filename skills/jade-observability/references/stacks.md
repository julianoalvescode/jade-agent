# Stack notes

Detect first, then follow the project. Examples below are starting points to verify against the repo's versions; do not add a dependency or starter unless the user asked.

## Spring Boot (Micrometer)

- Spring Boot instruments through the Micrometer Observation API: one `Observation` yields metrics and traces. Prefer it for custom work: inject `ObservationRegistry`, wrap the unit of work, add `lowCardinalityKeyValue` for bounded tags and `highCardinalityKeyValue` for ids (they go to traces, not metrics).
- `@Observed` needs the AOP support on the classpath and an `ObservedAspect` bean; check that it is present before relying on it.
- Plain metrics: `MeterRegistry` with `Counter`, `Timer`, `Gauge`. Use `Timer` with percentiles histogram only when the project already does; define meters once (constructor/bean), not per call with dynamic tags.
- Tracing: Micrometer Tracing bridges to OpenTelemetry (or Brave). Check `management.tracing.sampling.probability` (default is low) before saying a trace "should be there" in a local run; set it to `1.0` only in local or test config.
- Log correlation: trace and span ids are in MDC; make sure the log pattern or JSON encoder prints them (`logging.pattern.correlation` or the structured logging format in recent Boot versions).
- Actuator: expose only what the project already exposes; never open `/actuator/*` publicly or add sensitive endpoints (`env`, `heapdump`) as part of instrumentation.
- Test: `SimpleMeterRegistry` or `@AutoConfigureObservability` with an in-memory exporter; `OutputCaptureExtension` or a Logback `ListAppender` for logs. Newer Boot versions also ship an OpenTelemetry starter; do not migrate to it unprompted.

## Quarkus

- Metrics: `quarkus-micrometer` provides the Micrometer API; `quarkus-micrometer-opentelemetry` exports Micrometer metrics through OpenTelemetry. Traces and logs: `quarkus-opentelemetry` with `quarkus.otel.*` properties.
- The Micrometer Observation API is also available as an extension; use whichever the project already imports.
- Trace ids reach logs through MDC; confirm the console/JSON log format prints them.
- Test with `@QuarkusTest`, an in-memory span exporter bean, and `MeterRegistry` injected to read values.

## Node (Express, NestJS, Fastify)

- OpenTelemetry Node SDK with auto-instrumentations must load before the application imports (`--require`/`--import` or the project's `instrumentation.ts`). A new file imported too late produces no spans.
- Use `@opentelemetry/api` in application code (`trace.getTracer`, `startActiveSpan`, always `span.end()` in `finally`). Keep the SDK setup out of business code.
- Metrics: `prom-client` if the project uses it (create metrics once at module load, not per request; `route` from `req.route.path`, never `req.url`), otherwise the OTel metrics API.
- Logging: `pino` with `redact` for header and body paths and a mixin adding `trace_id`/`span_id`; `winston` with a format that does the same.
- Test: `InMemorySpanExporter` + `BasicTracerProvider`, or `supertest` then `register.metrics()`.
- Do not wrap every function in a span; unbounded span counts cost memory and money.

## Browser and React/Next.js

- Treat the browser as hostile and noisy: telemetry payloads are public. No tokens, form values, query strings with ids, e-mail or other PII in events, breadcrumbs, URLs, console capture or session replay (mask all inputs and text by default).
- What to capture: unhandled errors and promise rejections, React error boundaries (one report per error with component stack), failed `fetch` calls (status, route template, duration), Web Vitals, one event per key funnel step.
- Web Vitals: LCP, INP, CLS from real users, judged at the 75th percentile per route template and device class. "Good" thresholds: LCP up to 2.5 s, INP up to 200 ms, CLS up to 0.1. Lab runs (Lighthouse) are not RUM evidence. Use `web-vitals` or the framework hook (`useReportWebVitals` in Next.js) if already available.
- Attach `release` (git sha or version) and `environment` to every event; source maps are uploaded in CI to the error tracker, never served publicly, and only when authorized.
- Propagate `traceparent` to your own API origins only (configure allowed origins); never to third parties, and keep CORS allowing the header.
- OpenTelemetry browser instrumentation exists but parts are still experimental; prefer the project's existing RUM/error tool and report the maturity risk if proposing a new one.
- Sampling and consent: respect the project's consent banner and Do Not Track decisions; sample high-volume events (page views, clicks) but never sample errors to zero.
- Error grouping: stable fingerprint (error type + top frames), ignore known noise (extension errors, `ResizeObserver loop`) with an explicit list in code, not silently.
- Test: Playwright run that triggers the flow and asserts the outgoing telemetry request (URL, status, payload without PII) via `page.waitForRequest` or route interception.

## Other stacks

Python, Go and .NET: use the OpenTelemetry API and the project's logger; same rules for naming, context propagation, bounded labels and proof. .NET correlates logs with the active `Activity` automatically when the OTel SDK is configured.
