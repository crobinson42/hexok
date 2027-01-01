# @hexok/auth

## 0.3.1

### Patch Changes

- [#111](https://github.com/amsof/hexok/pull/111) [`bdb5c42`](https://github.com/amsof/hexok/commit/bdb5c428e418eeb237d0ded1fe180e28365f0c2d) Thanks [@crobinson42](https://github.com/crobinson42)! - Point the repository, issue and documentation links at `amsof/hexok` and https://amsof.github.io/hexok/. The old documentation address does not redirect.

## 0.3.0

### Minor Changes

- [#103](https://github.com/crobinson42/hexok/pull/103) [`bac0b0d`](https://github.com/crobinson42/hexok/commit/bac0b0d93bd969a745839449222fe1accc0448e9) Thanks [@crobinson42](https://github.com/crobinson42)! - Adds one-time codes: the `OneTimeCodes` port, its rules, and `MemoryOneTimeCodes`. It makes, stores, and checks a 6 to 10 digit code or a link code, for sign-in without a password or to confirm a phone number. The app sends the code. Nothing that existed changes. Upgrade `@hexok/auth-redis` and `@hexok/auth-jose` together with it.

### Patch Changes

- [#103](https://github.com/crobinson42/hexok/pull/103) [`d54d73a`](https://github.com/crobinson42/hexok/commit/d54d73a69de6dea0234ab65279e5e5a49b1dde67) Thanks [@crobinson42](https://github.com/crobinson42)! - The README says when to replace the credential version in an app with no passwords, and how to end some users' sessions sooner than the store's clocks.

## 0.2.0

### Minor Changes

- [#93](https://github.com/crobinson42/hexok/pull/93) [`c0425e7`](https://github.com/crobinson42/hexok/commit/c0425e70b3c62bdc94597b4c6d1470fb4f1aa3c6) Thanks [@crobinson42](https://github.com/crobinson42)! - `MemorySessionStore` now refuses what `RedisSessionStore` refuses. It takes an optional `identity` schema, with the same name and meaning as `RedisSessionStoreConfig.identity`, and `I` is inferred from it. `open` checks the identity you pass against the schema, as `RedisSessionStore` does at `open`, and then its JSON form, as Redis does at read, and throws the same `VALIDATION` error with its issues. `resolve` returns a new object parsed from the stored JSON, and with a schema it is the schema's output. If the stored identity fails the schema on read, the record is deleted and `resolve` returns `ended`, as in Redis. Before, a schema that accepted a `Date` passed in memory, and every Redis read failed its check, so logins ended.
  
  Behavior change, with or without a schema: an identity now makes a JSON round trip. A `Date` comes back as a string, a `Map` as `{}`, and a `bigint` throws at `open`. `resolve` no longer returns the object you passed to `open`, so a test that relies on instance identity, or that keeps a value that is not JSON in the memory store, must change.
  
  `@hexok/auth` is 0.x, so this minor is outside the `^0.1` range of `@hexok/auth-redis` and `@hexok/auth-jose`. Upgrade them together with it.

## 0.1.2

### Patch Changes

- [#43](https://github.com/crobinson42/hexok/pull/43) [`f490b89`](https://github.com/crobinson42/hexok/commit/f490b897288333e34821bf822849cb5c38df1f46) Thanks [@crobinson42](https://github.com/crobinson42)! - The README says how an app ends every session of a user, such as after a password reset. Deleting a list of sessions misses a login in progress. A version stored with the credential and compared in `resolving` does not.

## 0.1.1

### Patch Changes

- [#29](https://github.com/crobinson42/hexok/pull/29) [`88f9c4a`](https://github.com/crobinson42/hexok/commit/88f9c4a2e39f755c687e1833f58f148abf690180) Thanks [@crobinson42](https://github.com/crobinson42)! - The README documents API keys and service accounts built on `Authenticator` and `resolving`.

## 0.1.0

### Minor Changes

- [#27](https://github.com/crobinson42/hexok/pull/27) [`1c81cd3`](https://github.com/crobinson42/hexok/commit/1c81cd3c5b4a9490c7746b9a7b6ead35decc8038) Thanks [@crobinson42](https://github.com/crobinson42)! - New package. `Authenticator<I>` turns an opaque credential into the identity it proves, or a refusal for logs: `missing`, `invalid`, `expired`, or `ended`. `resolving(authenticator, resolve)` is the seam where the app turns that identity into its own actor. `Sessions` runs login, logout, and authentication over a `SessionStore` and a `SessionToken`, with an idle window and an absolute end. `MemorySessionStore`, `OpaqueSessionToken`, `StaticTokenAuthenticator`, and `DevAuthenticator` ship in the package. `bearerToken` reads an `Authorization` header, and `sessionConfig` reads the two lifetimes from an env record the app passes.

### Patch Changes

- Updated dependencies [[`f7d659f`](https://github.com/crobinson42/hexok/commit/f7d659f76589371c827b972cb98c30cedac40653)]:
  - hexok@2.2.6
