---
"@hexok/email": patch
---

The `InvalidHeader` message from `assertEmailMessage` names the refused field, such as `subject`, `from.name`, or `attachments.filename`. For a custom header it says `headers`. It never holds a value or a custom header name. The code is still `InvalidHeader`.
