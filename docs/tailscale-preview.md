# Live preview over Tailscale

Watch the development site from any device on your tailnet (laptop, phone, tablet) at a private HTTPS address such as `https://my-laptop.tail1234.ts.net`. Saved edits appear immediately: styles hot-reload and pages refresh on their own.

The preview runs the normal isolated development server (`npm run dev`, PGlite data in `.local/`). `tailscale serve` makes it reachable **only by devices signed in to your tailnet**. It is not public.

## One-time setup

1. Install Node 22 or newer, and install Tailscale and sign in.
2. In the Tailscale admin console, open **DNS** and make sure **MagicDNS** and **HTTPS Certificates** are enabled. If they are off, `tailscale serve` prints a link to turn them on.
3. Get the code:

   ```sh
   git clone https://github.com/helonmelon/yogilib-svelte.git
   cd yogilib-svelte
   npm ci
   ```

## Start the preview

Terminal 1, the development server (leave it running):

```sh
npm run dev
```

Wait for `VITE ... ready` and `Local: http://127.0.0.1:5173/`.

Terminal 2, share it on your tailnet:

```sh
tailscale serve --bg 5173
```

It prints the preview address, for example `https://my-laptop.tail1234.ts.net/`. Run `tailscale serve status` to see it again. Open that address on any device signed in to the same tailnet. The first visit can take a few seconds while Tailscale issues the HTTPS certificate.

On macOS, if `tailscale` is not found, use `/Applications/Tailscale.app/Contents/MacOS/Tailscale` in its place.

## Follow progress from another branch

The preview shows the files on the computer that runs `npm run dev`. To follow work pushed from another machine or a cloud session, update the checkout. The dev server picks up the change without a restart:

```sh
git fetch origin
git checkout <branch-name>
git pull
```

Run `npm ci` again if `package-lock.json` changed.

## Windows: run in the background and update automatically

`scripts/preview-windows.ps1` keeps the dev server running hidden, so you can close PowerShell. Every minute it checks GitHub for new commits on the branch you have checked out. When it finds some, it pulls them, runs `npm ci` if `package.json` or `package-lock.json` changed, and restarts the dev server. The open page reloads by itself. Run these from the project folder:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\preview-windows.ps1 start
```

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\preview-windows.ps1 status
```

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\preview-windows.ps1 stop
```

- It follows only the branch that is checked out. To watch another branch, run `stop`, `git checkout <branch-name>`, then `start`.
- It never overwrites your own edits: if you changed or committed files locally, it logs that and skips the update.
- Logs: `preview-updater.log` (updates) and `preview-dev.log` (dev server), both in the project folder and ignored by Git.
- It does not start again after a reboot; run `start` again.

## Stop the preview

Stop the development server with `Ctrl+C`. `--bg` keeps the Tailscale share configured even after a restart, so remove it when you are done:

```sh
tailscale serve --https=443 off
```

## Rules

- Use `tailscale serve`, **never `tailscale funnel`**. Funnel publishes to the whole internet, and the demo reader/uploader/admin buttons must never be public.
- The dev server listens on `127.0.0.1` only; Tailscale forwards to it locally. Do not change it to `0.0.0.0` for this.
- This is a development preview using disposable PGlite data. It never connects to live Neon.

## How it works

- `vite.config.ts` lists `.ts.net` in `server.allowedHosts`, so Vite accepts the Tailscale hostname. Vite rejects any other unknown hostname with "Blocked request. This host is not allowed."
- Tailscale ends HTTPS and forwards plain HTTP to the dev server. In development only, `src/hooks.server.ts` therefore also trusts the `https://` origin of the host being served. Without this, sign-in and all `/api/` requests fail with `403 Forbidden origin`. Production behaviour is unchanged.

## Troubleshooting

| Symptom                                                     | Fix                                                                                                                  |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `Blocked request. This host is not allowed.`                | You are using a custom domain rather than `*.ts.net`. Use the `ts.net` address, or add the host to `allowedHosts`.   |
| `502 Bad Gateway` from Tailscale                            | `npm run dev` is not running, or not on port 5173.                                                                   |
| `Forbidden origin`                                          | Open the `https://…ts.net` address that `tailscale serve status` shows.                                              |
| Terminal 1 shows `Local: http://127.0.0.1:5174/` (not 5173) | Port 5173 was busy, so Vite picked another one. Stop the other server, or run `tailscale serve --bg` with that port. |
| Page loads but does not update                              | Check that terminal 1 shows `hot updated` when you save, and that you edited the checkout the server runs from.      |
