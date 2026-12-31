# Demo applications: Studio and Voice

Two small web apps built on the public API, served by the gateway and meant to
be copied. Everything a visitor needs happens on the app's own page: connect a
wallet, create a key, add funds, see the balance, use the app, check a charge
on chain. The key in the page is always the visitor's own, and usage is billed
to their own deposit.

| Path | App | Models used |
|---|---|---|
| `/apps/` | index | |
| `/studio/` | **Studio**: a theme becomes a story of 2 to 4 pages, each with a picture and a narration | text, image, speech synthesis |
| `/voice/` | **Voice**: ask a question out loud (or type it) and hear the answer; it remembers the conversation | speech recognition, text, speech synthesis |

Both list what each request cost. Selecting a request id opens its on-chain
settlement proof.

## Enabling

Off by default. In the `gateway:` block of the config:

```yaml
  apps_enabled: true     # serves /apps/, /studio/ and /voice/ on the API port
```

Recording in Voice needs a secure origin (`https://` or `localhost`); browsers
do not offer the microphone elsewhere.

## Copying them to your own site

The apps use no private endpoint. Copy `src/internal/gateway/webapps/` to any
static host and set one line in `apps/shared/app.js`:

```js
export const GATEWAY = "https://openmodel.filfox.info";
```

The gateway you name must allow browser access (`gateway.cors.enabled`). How
the key, deposit and balance steps work, and how to write them yourself:
[tutorial-in-app-account.md](tutorial-in-app-account.md).

## Source

Plain ES modules, no dependencies, no build step. In `src/internal/gateway/webapps/`:

| File | Role |
|---|---|
| `apps/shared/app.js` | wallet, API key, deposit, API calls |
| `apps/shared/account.js` | the account panel, the cost table and the proof dialog |
| `apps/shared/app.css` | the common look |
| `studio/`, `voice/` | one `index.html` and one `app.js` each |
