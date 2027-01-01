import {
  MemoryConnectionStore,
  MemoryOAuthRecordStore,
} from '@hexok/oauth-server';
import { describeConnectionStore } from './connection-store-contract.js';
import { describeOAuthRecordStore } from './oauth-record-store-contract.js';

describeConnectionStore('memory', () => new MemoryConnectionStore());
describeOAuthRecordStore('memory', () => new MemoryOAuthRecordStore());
