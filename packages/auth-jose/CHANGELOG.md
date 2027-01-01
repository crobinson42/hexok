# @hexok/auth-jose

## 0.3.1

### Patch Changes

- [#111](https://github.com/amsof/hexok/pull/111) [`bdb5c42`](https://github.com/amsof/hexok/commit/bdb5c428e418eeb237d0ded1fe180e28365f0c2d) Thanks [@crobinson42](https://github.com/crobinson42)! - Point the repository, issue and documentation links at `amsof/hexok` and https://amsof.github.io/hexok/. The old documentation address does not redirect.

## 0.3.0

### Minor Changes

- [#103](https://github.com/crobinson42/hexok/pull/103) [`bac0b0d`](https://github.com/crobinson42/hexok/commit/bac0b0d93bd969a745839449222fe1accc0448e9) Thanks [@crobinson42](https://github.com/crobinson42)! - The `@hexok/auth` range follows its new minor, which adds one-time codes. `JoseSessionToken` does not change. Upgrade `@hexok/auth-jose` together with `@hexok/auth`.

### Patch Changes

- Updated dependencies [[`bac0b0d`](https://github.com/crobinson42/hexok/commit/bac0b0d93bd969a745839449222fe1accc0448e9), [`d54d73a`](https://github.com/crobinson42/hexok/commit/d54d73a69de6dea0234ab65279e5e5a49b1dde67)]:
  - @hexok/auth@0.3.0

## 0.2.0

### Minor Changes

- [#93](https://github.com/crobinson42/hexok/pull/93) [`c0425e7`](https://github.com/crobinson42/hexok/commit/c0425e70b3c62bdc94597b4c6d1470fb4f1aa3c6) Thanks [@crobinson42](https://github.com/crobinson42)! - The `@hexok/auth` range is now `^0.2.0`, because `@hexok/auth` 0.2.0 changes `MemorySessionStore` and a 0.x minor is outside the old `^0.1` range. `JoseSessionToken` does not change. Upgrade `@hexok/auth-jose` together with `@hexok/auth` 0.2.0.

### Patch Changes

- Updated dependencies [[`c0425e7`](https://github.com/crobinson42/hexok/commit/c0425e70b3c62bdc94597b4c6d1470fb4f1aa3c6)]:
  - @hexok/auth@0.2.0

## 0.1.1

### Patch Changes

- [#75](https://github.com/crobinson42/hexok/pull/75) [`0f9e7f0`](https://github.com/crobinson42/hexok/commit/0f9e7f01626a134e34fdcb5c912f62cf05231286) Thanks [@crobinson42](https://github.com/crobinson42)! - Update package dependencies and peer dependency ranges.

## 0.1.0

### Minor Changes

- [#27](https://github.com/crobinson42/hexok/pull/27) [`656188d`](https://github.com/crobinson42/hexok/commit/656188d4eddb3888497b66e3ccbdd259035cc10c) Thanks [@crobinson42](https://github.com/crobinson42)! - New package. `JoseSessionToken` issues and reads `@hexok/auth` session tokens as HS256 JWTs that carry only the session id, `iss`, `aud`, `iat`, and `exp`, with a pinned `typ` and a `kid` that selects among rotated secrets. `joseConfig` reads the secrets, issuer, and audience from an env record, and `generateSecret` makes a secret.

### Patch Changes

- Updated dependencies [[`1c81cd3`](https://github.com/crobinson42/hexok/commit/1c81cd3c5b4a9490c7746b9a7b6ead35decc8038), [`f7d659f`](https://github.com/crobinson42/hexok/commit/f7d659f76589371c827b972cb98c30cedac40653)]:
  - @hexok/auth@0.1.0
  - hexok@2.2.6
