# The service's HTTP API

Version 1, on `http://127.0.0.1:<port>` only. The route table and the statuses are constants in `@shipfr/contracts` (`API_ROUTES`, `HTTP_STATUS`); `@shipfr/client` is the one client.

## Routes

| Route | Body | Answer |
| --- | --- | --- |
| `POST /v1/addProject`, `relocateProject`, `showProject`, `listIssues`, `showIssue`, `editIssue`, `createIssue` | The method's input as JSON (`AddProjectInput`, `ScopeInput`, `EditIssueInput` and the rest) | The method's `Outcome` |
| `POST /v1/listProjects`, `POST /v1/workspace` | `{}` | The method's `Outcome` |
| `GET /v1/service` | none | `Outcome<ServiceStatus>`; `requests` counts the requests answered before this one |
| `POST /v1/service/stop` | `{}` | `Outcome<ServiceStop>`, then the service stops |

The answer is the same `Outcome` the in-process API returns, warnings included, so a client sees the same contract either way. A body that isn't JSON, or doesn't fit the method's input exactly (a missing or unknown key, a wrong type, `null` for a key that is absent when unset), is `invalid_input` with the paths in `details.issues`, and the method isn't called. Core still checks every value.

## Statuses

| HTTP | When |
| --- | --- |
| 200 | Success |
| 400 | `invalid_argument` |
| 401 | No `Authorization: Bearer <token>`, or the wrong token (`service.refused`) |
| 403 | A `Host` other than `127.0.0.1:<port>` or `localhost:<port>`, or an `Origin` other than `http://127.0.0.1:<port>` or `http://localhost:<port>` (`service.refused`) |
| 404 | `not_found`, or an unknown route |
| 409 | `ambiguous_project`, `ambiguous_issue`, `recovery_required`, `conflict` |
| 413 | A body over 8 MiB (`invalid_input`) |
| 422 | `validation_failed`, `schema_unsupported` |
| 503 | `store_unavailable` |
| 500 | `io_failure`, `internal` (a method that throws is `internal`) |

The body of every answer is an `Outcome`; clients read it and not the status.

## Checks

- **Token:** 32 random bytes, base64url, new at each start, in the record (`service/service.json`, mode 0600 in a 0700 folder). Compared through SHA-256 in constant time.
- **Host and Origin:** the Host check stops DNS rebinding (a page that points its own name at 127.0.0.1). A browser Origin that is not the service's own is refused even with the token. No CORS headers are sent.
- **Loopback only:** the server listens on 127.0.0.1, never 0.0.0.0 or `::`.

## Lifecycle

- **Start:** take `service/service.lock` (O_EXCL), listen, then write the record. So a record always has a listener behind it until the stop begins.
- **Stop** (on `POST /v1/service/stop`, SIGTERM, SIGINT or the idle timer): remove the record, stop taking connections, finish requests in flight, close, release the lock. The log gets one line, `stopped: <why>`.
- **Idle:** the timer starts when the service starts and again when each request ends; it doesn't run while a request is in flight. `SHIPFR_SERVICE_IDLE_MS` sets it (default 30 minutes).
- **The log** (`service/service.log`, 0600, replaced each start) holds the start line, the stop line and errors, never a request body or the token.
