# Incident Runbook

## Severity Levels

- SEV1: customers cannot pay. Page the on-call engineer immediately and open a public status update within 15 minutes.
- SEV2: a feature is degraded but payments work. Respond within one hour.
- SEV3: a minor problem with a workaround. Handle it on the next business day.

## Payments Are Slow or Failing

1. Check the `payment_latency_p95` dashboard. The normal value is below 800 ms.
2. Check the Stripe status page. If Stripe is down, turn on the `queue_payments` flag so that payments wait instead of failing.
3. If the problem started after a deployment, roll back before investigating.

## Database Connections Exhausted

The symptom is `FATAL: remaining connection slots are reserved` in the logs. Restart the workers first, because they hold the longest connections. Do not raise `max_connections` during an incident: it requires a database restart.

## After the Incident

Write a blameless review within 5 business days. Every action item needs an owner and a date.
