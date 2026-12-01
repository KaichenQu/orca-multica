# Multica for Orca

An [Orca](https://github.com/stablyai/orca) plugin for [Multica](https://multica.ai): your inbox as
a tree (project → parent issue → sub-issues), issues by status (the workspace's own statuses, custom ones included) with search and filters, issue detail
with comments, status and assignee changes, and batch changes. The UI text is Chinese.

## Install

Requires Orca ≥ 1.4.259 with plugins turned on.

```sh
orca plugin install <git-url> --json                              # prints the access it asks for and a fingerprint
orca plugin install <git-url> --json --approve <fingerprint>
```

From a local clone:

```sh
orca plugin dev load . --json                                     # exits 3 (approval_required) the first time
orca plugin dev load . --json --approve <fingerprint>
orca plugin open local.multica-inbox --panel multica
```

## Connect

1. In Multica create a personal access token (`mul_…`).
2. Open the **Multica** panel, paste the token, press **连接**. With one workspace on
   multica.ai nothing else is needed.

The token is kept only in Orca's encrypted plugin secrets, together with the server it was entered for: after
the Server URL changes it is not sent until it is entered again. The server must use https (loopback
addresses excepted).

## Settings

| Key | Default | Meaning |
| --- | --- | --- |
| `serverUrl` | `https://api.multica.ai` | API base URL; a self-hosted server's own address |
| `workspace` | empty | Workspace slug or ID; empty = the token's only workspace |
| `appUrl` | empty | Web app base URL for links; empty = what the server's `/api/config` reports |
| `pollIntervalSec` | 60 | Poll interval while the realtime channel is down; 600 while it is up |
| `notifyInbox` | true | One desktop notification per sync that finds new unread inbox issues, never on the first |

## Behaviour

- Updates arrive over Multica's realtime channel (`/ws`, token auth); polling is the fallback.
- The status bar shows the unread inbox count; pressing it refreshes.
- Comments are ordinary comments, as if typed in Multica (they may start the assignee's agent);
  status or assignee changes send `suppress_run`. Writes are never retried.
- **应用打开** (macOS) opens the issue in the Multica desktop app through
  `multica://open/issue?url=…`.

## Development

```sh
orca plugin types .     # writes .orca/types
orca plugin test .
orca plugin check .
```

## License

MIT, see [LICENSE](LICENSE).
