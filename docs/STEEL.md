# Live Steel verification

This procedure runs TracePilot on a real Steel browser session from your computer. The fixture server runs on your computer. The Steel browser reaches it through a URL that you supply.

## Keep the API key private

1. Copy the example file: `cp .env.example .env`. Git ignores `.env`.
2. Open `.env` in an editor and paste the key after `STEEL_API_KEY=`. Do not type the key in a shell command. Shell history records commands.
3. Do not commit `.env`. Do not paste the key into issues or logs.

The scripts read `.env` with Node's `process.loadEnvFile`. They print only "API key set (not shown)". Errors and viewer URLs go through a redaction filter. Trace files contain the session ID and a viewer URL without a query string.

## A. Steel Cloud

A cloud browser cannot reach `localhost` on your computer. Use a temporary tunnel. This example uses `cloudflared`. You do not need an account for a quick tunnel.

Terminal 1:

```
cloudflared tunnel --url http://localhost:4173
```

Copy the `https://<random>.trycloudflare.com` URL from the output.

Put these lines in `.env`:

```
TP_PROVIDER=steel-cloud
STEEL_API_KEY=<your key>
TP_FIXTURE_PUBLIC_URL=https://<random>.trycloudflare.com
```

Terminal 2:

```
pnpm install
pnpm demo:steel
```

Expected output (session IDs differ):

```
Fixture URL https://<random>.trycloudflare.com. Provider steel-cloud. API key set (not shown).

Search projects for 'billing' [id-mutation,text-change]
  provider=steel-cloud session=<uuid> connect=<ms> ms
  viewer: https://app.steel.dev/sessions/<uuid>
  ...
  expected behaviour: YES
Create a staging deployment of auth-service [ghost-submit]
  ...
  create         ABSTAINED  side-effecting action may have executed ...
  expected behaviour: YES   ground truth: {"searches":0,"deployments":1}
```

The command exits with code 0 only if both scenarios behave as expected. Traces go to `.tracepilot/runs/<task>-<condition>-<id>.json`. The script prints each path. The dashboard shows them with the Steel session ID and viewer link.

Optional benchmark on Steel (one session at a time):

```
pnpm benchmark:smoke --concurrency 1 --out results/steel-smoke
```

Stop the tunnel when you finish. The tunnel exposes the fixture site only. The ground-truth endpoint needs a random token that never leaves the process.

## B. Self-hosted Steel Browser

Start Steel Browser (image `ghcr.io/steel-dev/steel-browser`, API on port 3000):

```
docker run -p 3000:3000 -p 9223:9223 ghcr.io/steel-dev/steel-browser
```

Ports 3000 and 9223 have no authentication. Do not expose them to the internet.

Put these lines in `.env`:

```
TP_PROVIDER=steel-self-hosted
STEEL_BASE_URL=http://localhost:3000
TP_FIXTURE_PUBLIC_URL=http://host.docker.internal:4173
```

On Linux, add `--add-host=host.docker.internal:host-gateway` to `docker run`. If the connection fails because Steel reports a container-internal websocket host, add:

```
STEEL_WS_OVERRIDE=ws://localhost:3000
```

Then run `pnpm demo:steel`.

## Report the result

Send the console output, or commit the trace file from `.tracepilot/runs/`. Remove nothing except the viewer URL, if you prefer. The trace contains no key.
