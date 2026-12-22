# Error Codes

Every failed payment returns a `code` field. Use the code, not the message, in your integration.

## Card Errors

- `PAY-4010`: The card number is invalid. Ask the customer to type it again.
- `PAY-4012`: The bank declined the charge. Retrying will not help; the customer must contact the bank or use another card.
- `PAY-4015`: The card has expired. Ask for a new expiry date.
- `PAY-4019`: The bank requires 3-D Secure. Redirect the customer to `nextActionUrl`.

## Request Errors

- `PAY-4220`: The currency is not enabled for this account. Enable it in Settings, Currencies.
- `PAY-4225`: The amount is below the minimum of 50 cents.
- `PAY-4290`: Too many payment attempts for the same card in one hour. Wait before trying again.

## Provider Errors

- `PAY-5020`: Stripe did not respond within 20 seconds. The payment may still complete; check its status before creating another one.
- `PAY-5030`: The payment provider is under maintenance. Payments are queued and processed when it returns.
