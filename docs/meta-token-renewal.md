# Meta token renewal (Instagram and Threads)

The live publishers use two long-lived Meta tokens, stored as GitHub Actions secrets:

| Secret | Used by | Checked against |
| --- | --- | --- |
| `IG_ACCESS_TOKEN` | `automation/publish-instagram.mjs` | @artalgorithm and `IG_USER_ID` |
| `THREADS_ACCESS_TOKEN` | `automation/publish-threads.mjs` | @artalgorithm (and `THREADS_USER_ID` if set) |

On 4 December 2026 both tokens expired without warning and publishing failed for days. The workflow below now looks after them.

## What runs

`.github/workflows/meta-token-renewal.yml` runs every day at 03:17 UTC and can also be run by hand from the Actions tab. For each token, `automation/meta-token-renewal.mjs` does the following:

1. **Checks the token still works** and still belongs to the right account. This catches revoked access or a disconnected app within a day.
2. **Works out the token's age** from when its secret was last updated. That covers a token you paste in by hand as well as one this job renewed.
3. **Renews the token about 15 days after it was issued**, once fewer than 45 of its 60 days are left. It never renews a token less than 24 hours old, because Meta rejects that.
4. **Checks the new token and saves it.** The new token must belong to the same account and ID. Only then is it saved over the secret. It is never printed.

If anything fails, the run goes red and opens a GitHub issue called **"Meta token renewal needs attention"**. If that issue is already open, a comment is added instead. When the token is 14 days or less from expiry, the message starts with `URGENT`. A failed renewal is retried every day, so there are weeks of retries before a token can expire.

## Meta's rules this relies on

These are from Meta's developer docs, checked in December 2026:

- A long-lived token lasts 60 days. A refreshed token lasts 60 days from the refresh.
- A token can be refreshed only when it is at least 24 hours old and has not expired. **An expired token cannot be refreshed.** It has to be generated again in the Meta app dashboard.
- The Instagram refresh uses `GET graph.instagram.com/refresh_access_token` with `grant_type=ig_refresh_token`. It needs the `instagram_business_basic` permission.
- The Threads refresh uses `GET /refresh_access_token` with `grant_type=th_refresh_token`. It needs `threads_basic`. Meta's docs show the host `graph.threads.com`; this repo uses `graph.threads.net`, which the publisher already uses.
- On Threads, the app's permission grant lasts 90 days. Refreshing extends it **only for public profiles**, so @artalgorithm needs to stay public.

## One-time setup: the renewal access token

The built-in `GITHUB_TOKEN` cannot write Actions secrets, so the workflow needs its own token.

1. Go to GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token.
2. Set **Repository access** to *Only select repositories* and choose `algoart`.
3. Under **Repository permissions**, set **Secrets** to *Read and write*. Nothing else is needed; Metadata: read-only is added automatically.
4. Choose an expiry and note the date. GitHub emails you before it expires. If it lapses, the daily run fails and opens the issue.
5. Save the token as an Actions secret named `META_TOKEN_RENEWAL_PAT`. Paste it straight into GitHub and nowhere else.

Until this secret exists, the daily run still checks both Meta tokens. It then fails with an issue saying it cannot renew them.

## When the issue opens

- **"token is not usable"**: the token was revoked, has expired, or the app was disconnected. Generate a new token in the ALGO ART app's Instagram or Threads use case, update the secret, then run *Meta token health and renewal* by hand.
- **"could not be renewed"**: the token still works but Meta refused the refresh. Read the quoted Meta error. If the token can't be renewed before it expires, replace it by hand as above.
- **"META_TOKEN_RENEWAL_PAT is not configured"**, or a `401 Bad credentials` from `gh`: create or replace the renewal access token as described in the setup section.

Close the issue once a manual run is green.
