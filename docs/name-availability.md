# Name availability report

- **Checked:** 2026-12-31 (point-in-time; not a reservation or legal
  clearance).
- **Method:** read-only HTTP requests: npm registry `GET
  https://registry.npmjs.org/<url-encoded-name>` and GitHub REST API `GET
  https://api.github.com/repos/<owner>/<repo>` / `GET
  https://api.github.com/users/<name>`.
- **Decision:** **no rename was performed.** The project keeps the working
  name `agentkit`; this report records availability only.

## npm package names

| Name | Status | Observation |
|---|---|---|
| `agentkit` | **Taken** (HTTP 200) | `latest=0.0.0`, single version `0.0.0`, empty description, maintainer `tejaskumar`. Unrelated placeholder; blocks publishing unscoped `agentkit`. |
| `agentkit-cli` | **Taken** (HTTP 200) | `latest=1.0.0`, placeholder description for the `axon` AI agent development tool, maintainer `lakshyashishir`. |
| `@agentkit/cli` | **Not found** (HTTP 404) | Unclaimed registry name, but scoped publishing requires owning the `@agentkit` npm scope/org; name availability alone does not grant that. |
| `@agentkit/core` | **Not found** (HTTP 404) | Same npm scope caveat as above. |
| `agent-kit` | Not found (HTTP 404) | Unclaimed at check time. |
| `agentkit-dev` | Not found (HTTP 404) | Unclaimed at check time. |
| `agent-kit-cli` | Not found (HTTP 404) | Unclaimed at check time. |
| `agentkit-monorepo` | Not found (HTTP 404) | Unclaimed at check time. |
| `agentkit-core` | **Taken** (HTTP 200) | `latest=0.1.0`, "Universal AI agent middleware…", maintainer `fastuptime`. |
| `agentkit-ai` | **Taken** (HTTP 200) | `latest=0.5.63`, agentic coding orchestration description, maintainer `ajay976`. |

Closest free unscoped npm names: `agent-kit`, `agentkit-dev`, `agent-kit-cli`
(and `agentkit-cli` is taken). Scoped names would require controlling the
`@agentkit` npm scope.

## GitHub repository / owner names

| Name | Status | Observation |
|---|---|---|
| `github.com/agentkit` | **Taken** (HTTP 200) | GitHub **organization** `agentkit`, created 2018-11-21, 0 public repos. Top-level owner name unavailable. |
| `github.com/agentkit/agentkit` | Not found (HTTP 404) | Repository does not exist under that org. |
| `github.com/agent-kit` | **Taken** (HTTP 200) | GitHub **organization** `AgentKit`, created 2025-01-19, 2 public repos. |
| `github.com/agentkit-dev` | **Taken** (HTTP 200) | User/org name exists. |
| `github.com/agentkit-ai` | **Taken** (HTTP 200) | User/org name exists. |
| `github.com/agentkit-cli` | Not found (HTTP 404) | User/org name and repository absent at check time. |
| `Achraf-Rejouan/agentkit` | **Exists** (HTTP 200) | Current project repository (not archived). |
| `Achraf-Rejouan/agentkit-cli` | Not found (HTTP 404) | Available under the current owner at check time. |
| `Achraf-Rejouan/agent-kit` | Not found (HTTP 404) | Available under the current owner at check time. |
| `Achraf-Rejouan/agentkit-dev` | Not found (HTTP 404) | Available under the current owner at check time. |
| `Achraf-Rejouan/agentkit-ai` | Not found (HTTP 404) | Available under the current owner at check time. |

The current repository `Achraf-Rejouan/agentkit` can keep the name
`agentkit`; only a new top-level GitHub owner named `agentkit` would collide
with an existing organization.

## Release implication

Package version `0.1.0` is installable from the packed tarball
(`agentkit-0.1.0.tgz`). Publishing to the public npm registry under the
unscoped name `agentkit` is blocked by the existing placeholder; any future
publish requires either a different free name, ownership of an npm scope, or a
resolution with the current `agentkit` package owner. Per instruction, no
package or repository rename was performed, and no registry reservation was
attempted.
