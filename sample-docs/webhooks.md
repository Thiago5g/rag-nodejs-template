# Webhooks

Webhooks notify your server when something happens, so you do not need to poll the API.

## Events

- `payment.completed`: the money was captured.
- `payment.failed`: the final attempt failed.
- `refund.created`: a refund was requested.
- `dispute.opened`: a cardholder contested a charge.

## Verifying Signatures

Each request carries an `X-Acme-Signature` header: an HMAC-SHA256 of the raw body, computed with your endpoint secret. Compare it in constant time and reject requests older than five minutes.

## Delivery and Retries

Your endpoint must return a 2xx status within 10 seconds. Otherwise we try again up to 8 times over 24 hours, waiting longer each time. After that, the event is marked as undelivered and can be replayed from the dashboard for 30 days.

Events may arrive more than once and out of order. Store the `eventId` and ignore the ones you have already processed.
