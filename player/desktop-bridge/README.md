# Experimental local bridge

This is a Node.js development prototype, not an installer or a usable desktop application. It has no startup integration and does not play or add torrents. An experimental Windows console launcher connects the bridge to a Windows confirmation dialog; neither interactive password entry nor the dialog has been manually verified. Only after explicit confirmation does the pairing request receive a process-only token; local code can revoke it. The caller must keep the token and TorrServer credentials private and never persist them in browser storage or publish them in a URL.

The current process-wide token expires after 15 minutes by default, is invalidated when another pairing starts, and can be revoked locally. It is not bound to a Ryot account; this limitation prevents integration into the real application. The prototype is not distributed as an application.

The upstream host is fixed to `127.0.0.1`; its port defaults to 8090 and can be configured explicitly. TorrServer must be separately configured with `--httpauth` and an individual strong password; the bridge refuses to start unless an unauthenticated list request returns 401 and an authenticated list request returns a valid JSON array. This check does not prove protection of other TorrServer endpoints. Those endpoints may remain exposed to other websites. Do not use this prototype in practice until the protection of the entire local TorrServer API has been established. It does not configure or install TorrServer, and access to TorrServer itself must be restricted independently. Browser compatibility and end-to-end security are not established.

Run the isolated unit test with `node --test player/desktop-bridge/bridge.test.mjs`; it uses an ephemeral local port.
