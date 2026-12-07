const token = process.env.THREADS_ACCESS_TOKEN;
const expected = (process.env.EXPECTED_THREADS_USERNAME || 'artalgorithm').replace(/^@/, '');
// publish-threads.mjs posts as THREADS_USER_ID when it is set, so the token
// must belong to that same app-scoped user, not merely the right username.
const expectedUserId = String(process.env.THREADS_USER_ID || '').trim();

if (!token) {
  throw new Error('THREADS_ACCESS_TOKEN is not available to this workflow.');
}

const url = new URL('https://graph.threads.net/me');
url.searchParams.set('fields', 'id,username');
url.searchParams.set('access_token', token);

const response = await fetch(url, {
  headers: { 'accept': 'application/json' }
});

const data = await response.json();

if (!response.ok || data.error) {
  const safe = {
    status: response.status,
    error: data?.error?.message || 'Threads API verification failed',
    type: data?.error?.type || null,
    code: data?.error?.code || null
  };
  throw new Error(JSON.stringify(safe));
}

if (!data.id || !data.username) {
  throw new Error('Threads API returned no app-scoped user id or username.');
}

if (String(data.username).toLowerCase() !== expected.toLowerCase()) {
  throw new Error(
    'Token belongs to @' + data.username + ', expected @' + expected + '.'
  );
}

if (expectedUserId && String(data.id) !== expectedUserId) {
  throw new Error(
    'Token belongs to app-scoped user ' + data.id +
    ' but THREADS_USER_ID secret contains ' + expectedUserId + '.'
  );
}

console.log('Threads token verified successfully.');
if (!expectedUserId) {
  console.log('THREADS_USER_ID is not set; publishing will post as /me.');
}
console.log('Authorized account: @' + data.username);
console.log('App-scoped user ID: ' + data.id);
