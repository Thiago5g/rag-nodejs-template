# Security

## Sign-in

Passwords need at least 12 characters. After 5 wrong attempts the account is locked for 15 minutes.

Two-factor authentication is mandatory for administrators and optional for other roles. We support authenticator apps and hardware keys, but not SMS codes.

## Lost Access

If you lose the device used for two-factor authentication, sign in with one of the 10 recovery codes shown during setup. Without a code, another administrator must reset your access. Support never disables two-factor authentication by email.

## API Keys

Keys starting with `ak_test_` only reach the sandbox. Keys starting with `ak_live_` move real money and are shown once, when created.

Rotate live keys every 90 days. During a rotation, the old key keeps working for 48 hours so that you can deploy the new one without downtime.

## Card Data

Card numbers never reach your servers or ours: the browser sends them directly to the payment provider, and we store only a token. This keeps most customers in the simplest PCI questionnaire, SAQ A.
