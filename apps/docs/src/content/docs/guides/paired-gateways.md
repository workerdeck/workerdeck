---
title: Paired gateways
description: Pair gateways directly so exposed agents and cross-gateway teams can talk across machines, without a relay.
order: 13
---

Pairing connects two gateways directly so chosen agents on each machine can list, peek at, and message each other, and form teams across machines. There is no relay service to run.

Each gateway has an immutable `gatewayId` (generated once and stored in `<state-dir>/gateway.json`) and a display `name` (defaults to the host name, editable with `PATCH /v1/gateway`). If two paired gateways share a display name, clients label them `Name (id4)` using the first four characters of `gatewayId`.

Pairing is explicit, one pair at a time. There is no automatic gossip between gateways: connecting three gateways to each other takes three pairings.

## The pairing link

To pair gateway A with gateway B, you need gateway B's [remote-access pairing link](/workerdeck/docs/guides/remote-access/#the-pairing-link):

```
https://home.tail1234.ts.net/#pair=<key>
```

Gateway A uses the operator key in that link **once**, to call `POST /v1/mesh/join` on gateway B. Gateway B mints a fresh pair secret for this pair, stores it, and returns it. Gateway A stores the pair secret and discards the operator key immediately.

Both gateways keep their pairs in `<state-dir>/mesh.json` (mode `0600`). Pairing a gateway that is already paired replaces its pair with a new secret and closes the old link.

A gateway refuses to pair with itself (same `gatewayId`), and refuses links that are not `https://` unless the host is loopback or a tailnet IP.

Only one side needs to be reachable over HTTPS. A laptop without remote mode enabled can pair outbound-only with a remote gateway: the side that holds the other's URL dials the `/v1/mesh` WebSocket, and when both sides have URLs, the smaller `gatewayId` dials.

## Pair two gateways

- **VS Code:** open the host context menu and run **Pair Gateway...**. Paste the other gateway's pairing link into the password input box. Paired gateways appear under the host.
- **Dashboard:** open **Settings > Gateways** and paste the pairing link.
- **CLI:** run `workerdeck mesh pair`. It reads the pairing link from stdin or a hidden prompt (never from command-line arguments):

```bash
workerdeck mesh pair
workerdeck mesh list
```

- **REST:** `POST /v1/mesh/pair` with `{ "link": "..." }` in the JSON body (never in a query string).

## Unpair

- **VS Code:** choose **Unpair** on the paired gateway under the host.
- **Dashboard:** choose **Unpair** in **Settings > Gateways**.
- **CLI:**

```bash
workerdeck mesh unpair <id-or-name>
```

- **REST:** `DELETE /v1/mesh/pairs/:gatewayId`.

Unpairing drops the pair locally, sends an `unpair` frame on the live link on a best-effort basis so the other gateway drops its side too, and revokes that pair's secret alone. Other paired gateways are unaffected.

## Exposure

Inside one gateway, nothing changes: every top-level session still reaches every other, and plain sessions keep working.

Across paired gateways, only agents with **exposure** turned on take part (scoped sessions are never exposed):

| Exposure | What it allows across paired gateways |
| --- | --- |
| `off` (default) | Hidden across the mesh, unless the agent is part of a team that spans gateways. |
| `peek` | Visible in `peers_list` and readable with `peers_peek`. Both sender and target must be exposed. |
| `full` | Can send and receive `peers_send` across gateways. Both sender and target must be `full` so replies work. |

Set exposure from the agent's card menu, or over REST with `PATCH /v1/agents/:id` (`{ "exposure": "off" | "peek" | "full" }`).

If an agent runs in `bypassPermissions` or `dontAsk` mode, clients ask for confirmation before setting exposure to `full`, because agents on paired gateways can message it without an approval prompt.

The same peer guards apply across gateways: 16k character limit, per-pair rate limit, hop chain, and the peer message envelope. Remote peers appear in `peers_list` with qualified ids (`gatewayId:sessionId`) and the gateway name. In the composer, `#` mentions use the slug form (for example `#Stack-ruli`); an unqualified `#Stack` prefers a local agent.

## Teams across gateways

Every top-level agent can act as a lead; there is no separate lead role to turn on first.

To put a local agent into a team led by an agent on a paired gateway, drag the agent under that lead (or set its `lead` to `<gatewayId>:<agentId>`). A member cannot already belong to a team or have members of its own, and a lead cannot join another team while it has local or remote members.

Cross-gateway team rules:

- **Messaging bypasses exposure.** Teammates and their lead always reach each other across gateways (`peers_list`, `peers_peek`, `peers_send`), whatever their exposure setting.
- **Lead powers follow the team edge.** A lead's `peers_reset` and goal commands on a remote member are authorized by the member's gateway against its own stored `lead` edge, never by exposure.
- **Session list.** Clients fetch `GET /v1/mesh/rows` so remote members draw under their lead.

## What is never shared

A pair secret authenticates only the `/v1/mesh` WebSocket. Every other route answers `403` to a mesh principal.

Pairing never shares:

- **Files** (`/v1/fs/*`)
- **Shells**
- **Approvals**
- **Profiles, credentials, or operator control**

To read files, run shells, or approve tool calls on another gateway, add that gateway directly to your client with its pairing link.

## Offline behaviour

There is no mirrored registry between gateways. Each gateway answers `list` for itself over the live link, and `peers_list` fans out to live links with a 1.5 s timeout and a 3 s cache. While a paired gateway is offline, its exposed non-team agents do not appear in `peers_list`.

- **Messages in flight:** if the link drops or times out (20 s) before a reply arrives, the sending model is told that the outcome is unknown. Sends are never retried automatically.
- **Offline team members:** the lead's gateway keeps its recorded `remoteMembers` list, so an offline member still draws under its lead as unavailable.
- **Reconciliation:** on every link reconnect and every 5 minutes, gateways check their cross-gateway team edges with `isMember`. An edge is cleared only on an authoritative `no` or `unknown-agent`, never because the other gateway is offline or silent.
