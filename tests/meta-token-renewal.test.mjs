import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  renewalDecision, parseRefreshResponse, checkIdentity, PLATFORMS, REFRESH_BELOW_DAYS
} from '../automation/meta-token-renewal.mjs';

const DAY = 24 * 60 * 60 * 1000;
const now = Date.parse('2026-12-20T03:17:00Z');
const agedDays = days => new Date(now - days * DAY).toISOString();

test('never refreshes a token younger than 24 hours (Meta rejects it)', () => {
  assert.deepEqual(
    [renewalDecision({updatedAt: agedDays(0.5), now}).action, renewalDecision({updatedAt: agedDays(0.5), now}).reason],
    ['skip', 'younger-than-24h']);
});

test('leaves a fresh token alone, then refreshes about 15 days after issue', () => {
  assert.equal(renewalDecision({updatedAt: agedDays(5), now}).reason, 'not-due');
  assert.equal(renewalDecision({updatedAt: agedDays(60 - REFRESH_BELOW_DAYS - 0.1), now}).action, 'skip');
  assert.equal(renewalDecision({updatedAt: agedDays(60 - REFRESH_BELOW_DAYS + 0.1), now}).action, 'refresh');
  assert.equal(renewalDecision({updatedAt: agedDays(58), now}).reason, 'due');
});

test('still tries a token past its estimated expiry, and refuses an unknown age', () => {
  assert.equal(renewalDecision({updatedAt: agedDays(61), now}).reason, 'past-estimated-expiry');
  assert.equal(renewalDecision({updatedAt: undefined, now}).action, 'error');
});

test('accepts only a long-lived refreshed token', () => {
  assert.equal(Math.round(parseRefreshResponse({access_token: 'x', token_type: 'bearer', expires_in: 5183944}).expiresInDays), 60);
  assert.throws(() => parseRefreshResponse({access_token: 'x', expires_in: 3600}), /long-lived/);
  assert.throws(() => parseRefreshResponse({expires_in: 5183944}), /no access_token/);
});

test('a refreshed token must belong to the same account and id', () => {
  const want = {username: 'artalgorithm', userId: '42'};
  assert.deepEqual(checkIdentity({user_id: '42', username: 'ArtAlgorithm'}, want), {username: 'ArtAlgorithm', id: '42'});
  assert.throws(() => checkIdentity({user_id: '42', username: 'someoneelse'}, want), /expected @artalgorithm/);
  assert.throws(() => checkIdentity({id: '7', username: 'artalgorithm'}, want), /configured user id is 42/);
  assert.doesNotThrow(() => checkIdentity({id: '7', username: 'artalgorithm'}, {username: 'artalgorithm', userId: ''}));
});

test('uses the documented refresh grants and the secrets the publishers read', () => {
  assert.equal(PLATFORMS.instagram.grantType, 'ig_refresh_token');
  assert.equal(PLATFORMS.threads.grantType, 'th_refresh_token');
  assert.equal(PLATFORMS.instagram.secret, 'IG_ACCESS_TOKEN');
  assert.equal(PLATFORMS.threads.secret, 'THREADS_ACCESS_TOKEN');
  const workflow = readFileSync('.github/workflows/meta-token-renewal.yml', 'utf8');
  assert.match(workflow, /META_TOKEN: \$\{\{ secrets\.IG_ACCESS_TOKEN \}\}/);
  assert.match(workflow, /META_TOKEN: \$\{\{ secrets\.THREADS_ACCESS_TOKEN \}\}/);
});
