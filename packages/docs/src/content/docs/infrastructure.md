---
title: Company infrastructure
description: Logger, queue, startup checks, maintenance mode, integration events, webhooks, broadcast, email, SMS, schedule, quarantine, search, auth, and OAuth server packages that apps install beside hexok.
---

`hexok` stays the primitive kit. These packages are company drivers. An application installs the ones it uses. They are not dependencies of `hexok`.

Each package page is that package's README. The list is generated from the published workspaces, so a new package cannot ship without a page. See [Packages](/hexok/packages/).

Each adapter extends `Adapter` with its port. The composition root constructs it and passes it like any other adapter.

`@hexok/integration-events` is not an adapter. It publishes and subscribes versioned events between applications through any `Queue` adapter. See [its page](/hexok/packages/integration-events/).

`@hexok/webhooks` is not an adapter either. It sends an `EventCatalog`'s events to endpoints a product stores, signed as Standard Webhooks, over a `Queue` adapter that supports delay. The product implements its `WebhookEndpoints` port. See [its page](/hexok/packages/webhooks/).

`@hexok/preflight` has no port. The composition root awaits it before the server listens. See [its page](/hexok/packages/preflight/). `@hexok/maintenance` wraps the HTTP handler and pauses workers, and reads its state through a `MaintenanceSwitch` adapter. See [its page](/hexok/packages/maintenance/).

`@hexok/opensearch` has no port. An application names its own search ports for what it asks, and its adapters implement them with this toolkit. It keeps copies of rows right and gives each shape an index of its own. Fields, ranking, and permissions stay in the application. See [its page](/hexok/packages/opensearch/).

`@hexok/catch-up` repairs copies that missed an event, such as read models and search indexes. It reads what changed since a checkpoint and sets aside what fails. The application runs it from a scheduled use case and implements its `Checkpoints` port. See [its page](/hexok/packages/catch-up/).

`@hexok/auth` proves who a call is. Its `Authenticator` port turns a credential into the identity it proves, and `resolving` is the seam where the app turns that identity into its own actor. `Sessions` runs login, logout, and authentication for an app that signs its own users in. `@hexok/auth-redis` stores the sessions and `@hexok/auth-jose` signs the tokens. Only the gateway and the composition root import these packages. Use cases receive the app's actor, so an app can swap to an identity provider without changing a use case. See [its page](/hexok/packages/auth/).

`@hexok/oauth-server` lets outside apps, such as Claude and ChatGPT, use an app's API or MCP server for a person who approved it. `Connections` holds what each person allowed. `@hexok/oauth-server-oidc-provider` is the OAuth server and `@hexok/oauth-server-mongo` the storage. The app keeps its consent page, its scope names, and its own sign-in. See [its page](/hexok/packages/oauth-server/).
