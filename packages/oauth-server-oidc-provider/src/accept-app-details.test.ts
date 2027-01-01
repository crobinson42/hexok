import { expect, test } from 'vitest';
import { acceptAppDetails } from './accept-app-details.js';

test('what a server may settle is settled, and the rest is left for the library to check', () => {
  expect(
    acceptAppDetails({
      client_name: 'Editor',
      redirect_uris: ['editor://back'],
      token_endpoint_auth_method: 'client_secret_post',
      scope: 'trips:read',
    }),
  ).toEqual({
    client_name: 'Editor',
    redirect_uris: ['editor://back'],
    token_endpoint_auth_method: 'none',
    application_type: 'native',
  });
  const website = {
    redirect_uris: ['https://claude.test/back'],
    token_endpoint_auth_method: 'private_key_jwt',
  };
  expect(acceptAppDetails(website)).toEqual(website);
  const said = { application_type: 'web', redirect_uris: ['http://a.test/'] };
  expect(acceptAppDetails(said)).toEqual(said);
  expect(acceptAppDetails({ redirect_uris: 'no' })).toEqual({
    redirect_uris: 'no',
  });
});
