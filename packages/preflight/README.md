# @hexok/preflight

Startup checks. Install with `npm i @hexok/preflight`. It has no dependencies.

A server that listens is not proof that a release works. A variable can be missing, or a database can be out of reach. `preflight` runs your checks before the server listens, and rejects with every failure at once.

```ts
import { preflight } from '@hexok/preflight';

const { config } = await preflight({
  config: () => loadConfig(process.env),
});
await preflight({
  database: () => db.query('select 1'),
  schema: () => migrations.assertAtLeast(42),
});
server.listen(config.port);
```

A failure reads:

```text
PreflightError: preflight: 2 checks failed
  database: connect ECONNREFUSED 10.0.0.5:5432
  schema: did not finish in 5000 ms
```

Let the error end the process. A host that waits for a new version to be healthy then keeps the old one. A host that stops the old version first does not.

## Checks

A check is a function. It passes when it returns or resolves, and fails when it throws or rejects. `preflight` resolves with what each check returned, under its name and with its type.

Checks run at the same time. When one needs a value from another, call `preflight` twice, as above.

Each check gets an `AbortSignal`. It aborts when the check runs out of time. Use it to close what the check opened.

| Option | Default | Does |
| --- | --- | --- |
| `timeoutMs` | `5000` | How long each check may take. |
| `optional` | none | Checks that warn instead of failing. Their values are not returned. |
| `logger` | `console` | Receives one `warn` for each failed optional check. |

## Errors

`PreflightError` has `failures`, a list of `{ name, reason, cause }`. `reason` joins the error's message, its code, and its causes. It hides the credentials in a URL, such as `postgres://***@db`. It does not know any other secret, so a check must not put one in its message. `cause` is what the check threw, as it was.

## Writing a check

- Read, and change nothing. Checks run on every start of every replica.
- Check for a minimum schema version. With an exact match, an old replica that restarts during a rollout fails.
- Make a dependency `optional` when the process can run without it. A required check also stops a restart while that dependency is down.

## What it leaves to you

- Health checks. `preflight` runs once. Do not repeat the database check in a health check: when the database fails, every replica fails with it.
- Ending the process.
