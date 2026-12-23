# Logging

## Format

- JSON, one event per line, to stdout/stderr unless the project ships to a file. Keep the project's existing schema and field names.
- Required keys: `timestamp` (UTC, ISO 8601), `level`, `message` (constant text, no interpolated data), `service`, `trace_id`, `span_id`. Add `error.type`, `error.code` and `error.stack` (server side only) on failures.
- Variable data goes in separate fields, not in the message, so queries and redaction work. Use parameterized logging (`log.info("order created", kv("order_id", id))`, `logger.info({ orderId }, "order created")`).
- Correlation: take `trace_id`/`span_id` from the active OpenTelemetry context. Spring Boot with Micrometer Tracing puts them in MDC; configure the project's pattern or JSON encoder to print them. In Node, use the logger's OTel instrumentation or a mixin that reads the active span. Without a tracer, generate or accept a request id (`X-Request-Id`), put it in every line and return it in the response.
- Return the correlation id to the client on errors (`traceId` or `requestId` field/header) so support can find the logs. Do not return stack traces, SQL, hostnames or internal class names.

## Levels

| Level | Use |
| --- | --- |
| ERROR | Operation failed and someone may need to act. Includes unexpected exceptions and exhausted retries |
| WARN | Degraded but handled: retry succeeded, fallback used, deprecated call |
| INFO | Business milestones and lifecycle (startup, job finished). Low volume |
| DEBUG/TRACE | Local diagnosis. Off by default in production; never required for correctness |

Rules: expected client errors (validation, 401, 403, 404) are `INFO` or `WARN` at most, and counted in metrics. Log an exception once, where it is handled, with the cause attached; do not log and rethrow. No logging inside tight loops. Do not use logs as a metrics store (counting lines to know rates).

## Never log

| Category | Examples | If you need a trace of it |
| --- | --- | --- |
| Credentials | passwords, API keys, tokens, session ids, JWTs, private keys, connection strings, `Authorization`/`Cookie`/`Set-Cookie` headers | log the key id or last 4 chars at most, or nothing |
| Financial | full card number, CVV, bank account | token or last 4 digits |
| Personal | national id, e-mail, phone, address, birth date, health, biometrics, precise location, free text typed by the user | opaque internal id; masked value |
| Bodies | full request/response bodies, file contents, raw query strings | field allowlist, size only |
| Internals to clients | stack traces, SQL, file paths in responses | server-side log only |

Also: user-controlled values are untrusted in logs. Neutralize newlines and control characters (JSON encoding does this) to prevent log forging, and never build log text by concatenating raw input.

Use an allowlist, not a denylist: log the fields you chose, not the whole object. Add redaction in the logger configuration (masking converter, `pino` `redact` paths, serializers that drop headers) as defense in depth, not as the only control. Do not log `toString()` of entities or DTOs that may hold sensitive fields.

Security events (auth success/failure, permission denied, input rejection, admin actions) need a record with who, what, when, where and outcome, without the secret involved. Defer the full policy to the security skill.

## How to prove

1. Capture log output in a test and parse it as JSON; assert required keys and `trace_id` equal to the active span.
2. Push a sentinel secret and sentinel PII value through the code path; assert neither appears in any captured line, span attribute or exception message.
3. For an error path assert exactly one `ERROR` line and a generic client body with a correlation id.
4. Local run alternative: quote the real JSON line produced by one request (with sensitive values already absent), plus `grep` of the diff for `log.*(body|headers|password|token|authorization)`.
