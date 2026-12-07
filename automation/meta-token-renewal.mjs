#!/usr/bin/env node
// Daily health check and renewal for the long-lived Meta tokens used by the
// live publishers. One platform per run: `node automation/meta-token-renewal.mjs instagram|threads`.
//
// Meta's documented rules (Instagram API with Instagram Login and Threads API):
// a long-lived token lasts 60 days, can be refreshed once it is at least 24
// hours old, and can never be refreshed after it has expired. A refreshed
// token is valid for 60 days from the refresh.
//
// The token's age comes from when its GitHub secret was last updated, so a
// token pasted in by hand is picked up the same way as one this job renewed.
// Tokens are never printed: the new one is masked before anything else and
// passed to `gh secret set` on stdin.
import {execFileSync} from 'node:child_process';
import {appendFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const DAY_MS = 24 * 60 * 60 * 1000;
export const TOKEN_LIFETIME_DAYS = 60;
// Refresh once fewer than this many days are estimated to remain (about 15
// days after issue), leaving weeks of daily retries before expiry.
export const REFRESH_BELOW_DAYS = 45;
// A refreshed token must come back with at least this long to live.
export const MIN_REFRESHED_DAYS = 50;
export const URGENT_DAYS = 14;

export const PLATFORMS = Object.freeze({
  instagram: Object.freeze({
    label: 'Instagram',
    secret: 'IG_ACCESS_TOKEN',
    refreshUrl: 'https://graph.instagram.com/refresh_access_token',
    grantType: 'ig_refresh_token',
    meUrl: 'https://graph.instagram.com/me',
    meFields: 'user_id,username',
    idEnv: 'IG_USER_ID',
    usernameEnv: 'EXPECTED_IG_USERNAME'
  }),
  threads: Object.freeze({
    label: 'Threads',
    secret: 'THREADS_ACCESS_TOKEN',
    refreshUrl: 'https://graph.threads.net/refresh_access_token',
    grantType: 'th_refresh_token',
    meUrl: 'https://graph.threads.net/me',
    meFields: 'id,username',
    idEnv: 'THREADS_USER_ID',
    usernameEnv: 'EXPECTED_THREADS_USERNAME'
  })
});

// Pure decision from the secret's last update time.
export function renewalDecision({updatedAt, now}) {
  const updated = Date.parse(updatedAt || '');
  if (!Number.isFinite(updated)) return {action: 'error', reason: 'secret-update-time-unknown'};
  const ageDays = (now - updated) / DAY_MS;
  const estimatedDaysLeft = TOKEN_LIFETIME_DAYS - ageDays;
  const base = {ageDays, estimatedDaysLeft};
  if (ageDays < 1) return {...base, action: 'skip', reason: 'younger-than-24h'};
  if (estimatedDaysLeft > REFRESH_BELOW_DAYS) return {...base, action: 'skip', reason: 'not-due'};
  return {...base, action: 'refresh', reason: estimatedDaysLeft <= 0 ? 'past-estimated-expiry' : 'due'};
}

export function parseRefreshResponse(data) {
  const token = typeof data?.access_token === 'string' ? data.access_token.trim() : '';
  const expiresIn = Number(data?.expires_in);
  if (!token) throw new Error('Refresh response contained no access_token.');
  if (!Number.isFinite(expiresIn) || expiresIn < MIN_REFRESHED_DAYS * 86400) {
    throw new Error('Refresh response expires_in is ' + data?.expires_in + ' seconds; expected a ~60-day long-lived token.');
  }
  return {token, expiresInDays: expiresIn / 86400};
}

export function checkIdentity(data, {username, userId}) {
  const returnedId = String(data?.user_id || data?.id || '').trim();
  const returnedName = String(data?.username || '');
  if (!returnedId || !returnedName) throw new Error('Token check returned no user id or username.');
  if (returnedName.toLowerCase() !== username.toLowerCase()) {
    throw new Error('Token belongs to @' + returnedName + ', expected @' + username + '.');
  }
  if (userId && returnedId !== userId) {
    throw new Error('Token belongs to user id ' + returnedId + ' but the configured user id is ' + userId + '.');
  }
  return {username: returnedName, id: returnedId};
}

// Meta error bodies never include the token; keep only the safe fields.
function safeError(what, response, data) {
  return new Error(what + ': ' + JSON.stringify({
    status: response.status,
    error: data?.error?.message || null,
    type: data?.error?.type || null,
    code: data?.error?.code || null
  }));
}

async function getJson(url, what) {
  const response = await fetch(url, {headers: {accept: 'application/json'}});
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.error) throw safeError(what, response, data);
  return data;
}

async function whoAmI(cfg, token) {
  const url = new URL(cfg.meUrl);
  url.searchParams.set('fields', cfg.meFields);
  url.searchParams.set('access_token', token);
  return getJson(url, cfg.label + ' token check failed');
}

function gh(args, input) {
  // META_TOKEN_GH_STUB (tests only) swaps the gh CLI for a Node stub script.
  const stub = process.env.META_TOKEN_GH_STUB;
  const [cmd, pre] = stub ? [process.execPath, [stub]] : ['gh', []];
  return execFileSync(cmd, [...pre, ...args], {encoding: 'utf8', input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe']});
}

function summary(line) {
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + '\n');
}

async function main() {
  const name = process.argv[2];
  const cfg = PLATFORMS[name];
  if (!cfg) throw new Error('Usage: meta-token-renewal.mjs ' + Object.keys(PLATFORMS).join('|'));
  const token = String(process.env.META_TOKEN || '').trim();
  if (!token) throw new Error(cfg.secret + ' is not available to this workflow.');
  const expected = {
    username: (process.env[cfg.usernameEnv] || 'artalgorithm').replace(/^@/, ''),
    userId: String(process.env[cfg.idEnv] || '').trim()
  };

  // Daily: prove the current token still works for the right account. This
  // runs even before the renewal PAT is set up, so a dead token is reported.
  try {
    checkIdentity(await whoAmI(cfg, token), expected);
  } catch (error) {
    throw new Error(cfg.label + ' token is not usable. It may have expired or been revoked, or the app ' +
      'was disconnected; it needs replacing by hand. ' + error.message);
  }

  if (!process.env.GH_TOKEN) {
    throw new Error(cfg.label + ' token works, but META_TOKEN_RENEWAL_PAT is not configured, so it ' +
      'cannot be renewed automatically. See docs/meta-token-renewal.md.');
  }
  const secrets = JSON.parse(gh(['secret', 'list', '--json', 'name,updatedAt']));
  const updatedAt = secrets.find(s => s.name === cfg.secret)?.updatedAt;
  const decision = renewalDecision({updatedAt, now: Date.now()});
  if (decision.action === 'error') throw new Error('Could not read when ' + cfg.secret + ' was last updated.');
  const left = Math.floor(decision.estimatedDaysLeft);

  if (decision.action === 'skip') {
    summary('- ' + cfg.label + ': token works; about ' + left + ' days left; ' +
      (decision.reason === 'younger-than-24h' ? 'too new to refresh yet.' :
        'refresh due in about ' + Math.ceil(decision.estimatedDaysLeft - REFRESH_BELOW_DAYS) + ' days.'));
    return;
  }

  const url = new URL(cfg.refreshUrl);
  url.searchParams.set('grant_type', cfg.grantType);
  url.searchParams.set('access_token', token);
  let refreshed;
  try {
    refreshed = parseRefreshResponse(await getJson(url, cfg.label + ' refresh failed'));
  } catch (error) {
    const urgency = left <= URGENT_DAYS ? 'URGENT: ' : '';
    throw new Error(urgency + cfg.label + ' token could not be renewed, about ' + left + ' days left. ' + error.message);
  }
  console.log('::add-mask::' + refreshed.token);

  checkIdentity(await whoAmI(cfg, refreshed.token), expected);
  gh(['secret', 'set', cfg.secret], refreshed.token);
  summary('- ' + cfg.label + ': renewed and verified; new token valid for ' +
    Math.floor(refreshed.expiresInDays) + ' days (until about ' +
    new Date(Date.now() + refreshed.expiresInDays * DAY_MS).toISOString().slice(0, 10) + ').');
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(error => {
    console.log('::error::' + error.message);
    // The alert step quotes this in the GitHub issue; it never holds a token.
    if (process.env.META_TOKEN_ERROR_FILE) appendFileSync(process.env.META_TOKEN_ERROR_FILE, '- ' + error.message + '\n');
    process.exit(1);
  });
}
