# @hexok/oauth-server

## 0.1.0

### Minor Changes

- [#113](https://github.com/amsof/hexok/pull/113) [`3168e3e`](https://github.com/amsof/hexok/commit/3168e3e9f2d7e9d95f4b8df9cd29ee480b99843e) Thanks [@crobinson42](https://github.com/crobinson42)! - Add `@hexok/oauth-server`: let outside apps, such as Claude and ChatGPT, act for a person. `Connections` holds what an app asks for, what the person answers, and whether it still holds, with an optional account for each connection. The ports are `OAuthServer`, `ConnectionStore`, and `OAuthRecordStore`, with memory stores for tests.
