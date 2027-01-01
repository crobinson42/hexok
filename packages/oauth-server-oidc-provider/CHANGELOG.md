# @hexok/oauth-server-oidc-provider

## 0.1.1

### Patch Changes

- [#117](https://github.com/amsof/hexok/pull/117) [`9c623ad`](https://github.com/amsof/hexok/commit/9c623ad2528a86112e4b36aa6239e11818af92cd) Thanks [@crobinson42](https://github.com/crobinson42)! - The rate limiter's keys hold a hash of the client's address instead of the address. Counts start again once, when you deploy it.

- [#115](https://github.com/amsof/hexok/pull/115) [`88a76e6`](https://github.com/amsof/hexok/commit/88a76e68798cffcc5fea9194ba24d6e5d42a3306) Thanks [@crobinson42](https://github.com/crobinson42)! - `fetch` answers 503 with `Retry-After` when the rate limiter cannot reach its store. It rejected, and a process that did not catch that ended.
- Updated dependencies [[`3f9f449`](https://github.com/amsof/hexok/commit/3f9f449d1506cab130f5dee3731b29e3445ecd9e)]:
  - @hexok/oauth-server@0.2.0

## 0.1.0

### Minor Changes

- [#113](https://github.com/amsof/hexok/pull/113) [`3168e3e`](https://github.com/amsof/hexok/commit/3168e3e9f2d7e9d95f4b8df9cd29ee480b99843e) Thanks [@crobinson42](https://github.com/crobinson42)! - Add `@hexok/oauth-server-oidc-provider`: an OAuth 2.1 server for outside apps and MCP clients, as one Fetch handler on `oidc-provider`.

### Patch Changes

- Updated dependencies [[`3168e3e`](https://github.com/amsof/hexok/commit/3168e3e9f2d7e9d95f4b8df9cd29ee480b99843e)]:
  - @hexok/oauth-server@0.1.0
