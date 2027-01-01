# @hexok/oauth-server-mongo

MongoDB storage for `@hexok/oauth-server`. Install with `npm i @hexok/oauth-server-mongo`. `mongodb` 7 or 8 is a peer dependency.

```ts
import { MongoConnectionStore, MongoOAuthRecordStore } from '@hexok/oauth-server-mongo';

const connections = new MongoConnectionStore({ db });
const records = new MongoOAuthRecordStore({ db });
await connections.start();
await records.start();
```

The application owns the client. `start()` creates the collections' indexes when they are missing, and the user needs the `createIndex` right for it. It only creates indexes, so a project with a migration step can call it there instead. One that keeps its own list of every collection's indexes takes them from `connectionIndexes` and `oauthRecordIndexes`. Without them, unused connections and expired records stay. It throws when an index with the same name and another definition exists. `stop()` does nothing.

| Adapter | Collection | Holds |
| --- | --- | --- |
| `MongoConnectionStore` | `connections` | What each person allowed. No token. |
| `MongoOAuthRecordStore` | `oauth_records` | Tokens, grants, registered apps, and waiting requests. |

Pass `collection` to use another name.

## What is stored

The id of a token is the token, so a record's `_id` is the SHA-256 of its kind and id. A copy of the database holds no token, code, or ticket that works.

MongoDB deletes expired records, and connections nobody used for 90 days, with TTL indexes. Its deletion runs once a minute. Reads of a record check the time too, so an expired record is never used.

A connection reads only the fields it knows, so a document that another writer added fields to is fine.

Connected apps live through a deploy only while the collections, the document shape, and the hashing stay the same. A change to them is a major version, with a migration.

## Requirements

Use a primary read preference and a majority write concern, which are the defaults on a replica set. A lagging secondary would accept a token after the person disconnected the app.
