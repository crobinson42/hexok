---
"@hexok/queue-redis": minor
---

`maintain({ dropIdleGroups })` no longer destroys a group that has an unread entry. It destroyed any group with no consumers and nothing pending. Since 4.0 removes idle consumers after an hour, a group whose workers were down lost its backlog. It now destroys a group only when no entry follows its last-delivered id, and the check and the destroy run in one script. The report lists a kept group in `skipped` with the new reason `unread-entries` and an optional `group`, in a dry run too. A `never-delivered` skip carries `group` too. Code that switches on `RedisQueueMaintainSkipReason` must handle the new member, which is why this is a minor. A role that runs `maintain({ dropIdleGroups })` under a restricted user needs `+xrange`.

The README now says that `maintain({ retentionMs })` trims past unfinished entries, so it breaks the `keepUnfinishedFor` promise.
