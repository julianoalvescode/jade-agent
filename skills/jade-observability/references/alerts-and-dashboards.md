# Alerts and dashboards

Scope: write or review them as files in the repo (Prometheus rules, Grafana JSON, Terraform, YAML) when the project keeps them there. Do not edit shared or production monitoring systems without an explicit request; propose the text instead.

## Alert design

| Rule | Detail |
| --- | --- |
| Alert on symptoms | User-visible failure: error ratio, latency over the SLO threshold, availability, job not completing, queue age. Causes (CPU, GC, one pod restart) go on dashboards |
| Few alerts | Every page must need a human now. If nobody would act at 3 a.m., it is a ticket or a dashboard panel |
| Ratio over count | Error rate as share of requests over a window, with a minimum traffic guard so one error at low volume does not page |
| `for` duration | Avoids flapping; short enough for the impact |
| Multi-window burn rate | When the project defines SLOs, alert on error-budget burn (fast and slow windows) instead of raw thresholds |
| Labels | Same small set on every rule (`severity`, `team`/`service`); same severity meanings everywhere. Keep high-cardinality values (trace id, URL, query text) out of labels; put them in annotations |
| Annotations | `summary` (what is broken for users), `description` (current value, threshold), `runbook_url`, `dashboard_url` |
| Runbook | Every paging alert links a runbook with: meaning, impact, first checks (which dashboard, which log query, which trace filter), mitigation, escalation. Create or update the runbook in the same change; if the repo has no docs location, put the text in the PR and mark `NOT RUN` for publication |
| Absent data | Add an alert or panel for missing metrics for critical signals (job last success, heartbeat) |
| Test | `promtool check rules` and `promtool test rules` when installed; otherwise review the PromQL by hand and say `NOT RUN` |

Template (adapt to the project's tool):

```yaml
- alert: OrdersApiHighErrorRatio
  expr: |
    sum(rate(http_server_request_duration_seconds_count{route="/orders",status_class="5xx"}[5m]))
      / sum(rate(http_server_request_duration_seconds_count{route="/orders"}[5m])) > 0.05
    and sum(rate(http_server_request_duration_seconds_count{route="/orders"}[5m])) > 1
  for: 10m
  labels: { severity: page, team: orders }
  annotations:
    summary: "Orders API returns errors to more than 5% of requests"
    runbook_url: "https://<docs>/runbooks/orders-api-errors"
```

## Dashboards

- One dashboard per service, same layout: top row RED (rate, error ratio, duration p50/p95/p99), then dependencies (per downstream: rate, errors, duration), then resources (USE), then business counters, then deploy markers.
- Each panel answers one question; title says which, with unit and threshold line. No 80-graph walls.
- Variables for `environment`, `service`, `route`; dashboards stored as code with the service when the project does that.
- Add exemplars or links from latency panels to traces and from alerts to dashboards and log queries.
- Front-end dashboard: Web Vitals p75 per route, JS error rate per release, failed API calls per route, funnel steps.

## Review checklist (read-only review of alerts/dashboards in a diff)

1. Does it page on a symptom, with a threshold tied to an SLO or measured baseline?
2. Is there a runbook link, and does the runbook exist?
3. Are metric names and labels the ones the code really emits (grep the code or the instrumentation version)?
4. Is the label set bounded, and are routing labels consistent?
5. Is there a guard for low traffic and for missing data?
6. After a semantic-convention or instrumentation upgrade, were old names searched in all rules and dashboards?
