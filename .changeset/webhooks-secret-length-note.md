---
"@hexok/webhooks": patch
---

The README says that the Standard Webhooks spec recommends a key length of 24 to 64 bytes, that `generateSecret` makes 32, and that the package does not check length. A mangled secret decodes to a shorter key, so an application checks the length of the secrets it accepts or stores.
