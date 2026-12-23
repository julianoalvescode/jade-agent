# Signals: what to measure and how to name it

## Pick the method

| Method | Applies to | Signals |
| --- | --- | --- |
| RED | Anything that serves requests (endpoint, consumer, job) | Rate, Errors, Duration |
| USE | Every resource (CPU, memory, pool, queue, disk) | Utilization, Saturation, Errors |
| Four golden signals | A user-facing system as a whole | Latency, traffic, errors, saturation |

RED says how users fare; USE says how machines fare. Use RED for new code paths, USE for the resources they consume.

## Metrics

- Instrument types: counter (only goes up: requests, failures), gauge (current value: queue depth, pool in use), histogram/timer (durations, sizes). Use a histogram for latency, never an average.
- Track successful and failed requests separately in duration: a fast error flatters latency; a slow error is worse.
- Count outcomes with a bounded label (`outcome=success|client_error|server_error|timeout`), not one metric per outcome.
- Histogram buckets multiply series: each bucket adds a series per label combination. Reuse the framework's default buckets or the project's SLO buckets.
- Use `route` as the template (`/orders/{id}`), never the resolved path. Unmatched routes map to one constant (`NOT_FOUND`).
- Status as class (`2xx`, `4xx`, `5xx`) unless the project already uses exact codes.
- A job or batch also exports `last_success_timestamp_seconds` so "did not run" is alertable.

## Traces

- One server span per inbound request or message, created by auto-instrumentation when present. Add manual spans only for meaningful units of work (a use case, an external call without instrumentation), not every method.
- Server spans: set error status for 5xx and unhandled exceptions; 4xx is not an error on the server side. Client spans: 4xx and 5xx are errors.
- Record exceptions on the span once (`recordException` / `setStatus(ERROR)`), with a stable `error.type`.
- Attributes: low-to-medium cardinality, no PII, no payloads. Ids are allowed as attributes when policy allows (traces are sampled and cheaper per value than metric labels), never as span names.
- Queue and batch work: link the consumer span to the producer context (parent for single message, span links for batches). Producer injects `traceparent` and `tracestate` into message headers; consumer extracts.
- Long-running jobs: one root span per run, child spans per step; do not keep one span open for hours.
- Context propagation: W3C Trace Context is the default; `baggage` only for non-sensitive routing keys, since it travels to every downstream service and third party.
- Async code (promises, thread pools, `@Async`, reactive): use the framework's context-propagating executor or wrapper; a test must show the child span has the right parent.

## Semantic conventions (use, do not invent)

| Area | Stable names to prefer |
| --- | --- |
| HTTP server/client | `http.request.method`, `http.response.status_code`, `http.route`, `url.path`, `server.address`; metric `http.server.request.duration` (seconds) |
| Resource | `service.name`, `service.version`, `deployment.environment.name` |
| Errors | `error.type`, exception events |
| Database | `db.system`, `db.operation.name`, `db.collection.name`; never the raw query text with values |
| Messaging | `messaging.system`, `messaging.destination.name`, `messaging.operation.type` (conventions are still evolving: confirm against the instrumentation version in the repo) |

Upgrading instrumentation can rename attributes and metrics and silently break dashboards and alerts. When a dependency bump touches telemetry, search dashboards/alerts in the repo for the old names and list them as follow-ups.

## Naming examples

| Good | Bad | Reason |
| --- | --- | --- |
| `orders_created_total{outcome="success"}` | `orders_created_success_total`, `orders_created_user_42` | outcome is a label; ids never in names |
| `payment_gateway_request_duration_seconds` | `payment_ms` | base unit, domain prefix |
| span `POST /orders` | span `POST /orders/8841?token=...` | template only |
| `queue_depth` gauge | `queue_depth_per_message_id` | unbounded label |
