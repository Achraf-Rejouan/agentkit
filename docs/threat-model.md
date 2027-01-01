# Threat model

This document faithfully summarizes the security model from
`PROJECT_SPEC.md` §13 (Revision 1.6) for agentkit `0.1.0`. It states what
agentkit can and cannot guarantee; it does not claim containment or
completeness.

## Capabilities and honest guarantees

| Capability | Meaning | Honest guarantee |
|---|---|---|
| Prevention | Action stopped before it happens | Only for actions routed through a supported blocking hook that actually runs and is honored |
| Detection | Problem found afterwards | Only changes visible in the tree or log at a checkpoint |
| Verification | A fact confirmed now | Specific facts: hooks fire (canary), config digests match, check X passed on tree T |
| Audit | Record of what the tool saw and decided | Faithful to events received; tamper-evident against accidents and naive edits |

## What agentkit promises

1. If a hook runs and the agent honors the block signal, matching deterministic
   rules produce the documented verdict; fail-open/closed behavior is
   documented per agent and event class.
2. Evidence states exactly which tree, command and declared context were
   checked.
3. `doctor` reports `unknown` for anything it cannot verify.
4. No network traffic and no telemetry by default.
5. Repository-defined commands never run without a local trust approval of
   their resolved definitions.
6. An `error` is never reported as a pass.
7. Logs are local, owner-only (`0600`/`0700`), and tamper-evident against
   accidental and naive modification.

## What agentkit refuses to promise

- Containment of a malicious or prompt-injected agent.
- Protection from same-user file, environment or process access (including the
  agent reading the salt, logs or trust store).
- Coverage of indirect execution (scripts, `npm run`, `make`, `bash -c`, shell
  expansion).
- That hooks run or that the agent honors blocks.
- Log completeness or non-repudiation.
- Mutual exclusion of log writers if lock-owner liveness is misclassified
  (§6.4.6 of the specification).
- Complete secret redaction.
- Code correctness.
- Sandboxing of agents **or of checks**.

## Threat summary

| Threat | V1 stance |
|---|---|
| Malicious or compromised skills | Out of V1 (post-V1 lockfile and scan) |
| Prompt injection via reports | Reports are truncated, sanitized and quoted as untrusted |
| Config tampering | Prevent (protected paths, best effort) and detect (digest vs approval) |
| Hook bypass / hook not firing | Verify (canary), `doctor`; cannot prevent |
| Malicious repository configuration | Trust gating of resolved check set; hardened Git helper; environment allowlist |
| Agent-written code executed by the gate | **Not mitigated.** Checks run project code, including code the agent just wrote, with the user's OS permissions, possibly outside the agent's own sandbox. Trust covers which commands run, not what they do. Top documented limitation. |
| Log tampering by a same-user adversary | Not prevented; chain gives evidence of accidental or partial edits only |
| Secret leakage via logs | Allowlist projections; never-store list; best-effort redaction |

## Privacy

**Never stored in the default log or evidence:** absolute paths, usernames,
hostnames; environment values (other than HMAC digests of declared `affects`
variables); raw `argv` beyond the committed template; file contents; prompts,
transcript contents and transcript paths; raw stdout/stderr (only sizes,
hashes, and a redacted, capped excerpt in the TTL'd blob store); URLs with
credentials or query strings; remote URLs; MCP server arguments; commands
checked by Guard other than a redacted form (≤ 300 chars) plus a keyed digest;
secrets in any form. Transient lock owner files (`owner.json`) in the state
directory necessarily contain host and PID; they are neither log nor evidence
and are never copied into either.

- **Payloads:** default is an allowlist projection plus
  `PayloadRef {sha256, bytes, shape}`. Raw capture is opt-in per session into
  `raw/` (`0600`, TTL 24 h, never inside the chain; `init` ensures it is not
  under version control). Fixtures come from deliberate recording in a scratch
  repo followed by a sanitize pass and human review; replay runs at the
  normalized-event level with recorded policy and config digests.
- **Redaction** is best-effort: authorization headers, `--password`, `token=`,
  URLs with credentials, env assignments, private-key headers and well-known
  token formats. Redaction regressions are tested against a synthetic-secret
  corpus. Stored excerpts also sanitize the repo root to repo-relative, the
  home directory to `~`, and other absolute paths to `<abs>`.
- **Unknown adapter fields** are preserved only in memory during parsing and
  are never persisted to logs, evidence or reports.
- **User-level trust:** check-set and agent-config approvals live in the
  user-level `_trust` stream with its own lock and chain verification.
  Approvals from the removed per-repo location are ignored, not migrated.

## Environment digest threat model

The salt (32 random bytes, `0600`, store-local) keys an HMAC-SHA256 over
`name\0value`. It protects against someone holding only the logs (no
precomputed table, no cross-store correlation). It does **not** protect against
anyone who can read both logs and salt (offline brute force of low-entropy
values; a `cp -r` of the store defeats it), equality leakage within a store
(intended), or inference of change history. The salt never appears in logs,
reports or diagnostic exports. `affects` is for configuration values, never
credentials.

## Locking and filesystem assumptions

Mutual exclusion is **conditional** on sound liveness classification, a mutex
serializing every creation and takeover of the lock path, and local POSIX
rename semantics. If liveness is misclassified, a live owner can be overlapped
by a contender and the overlap can only be detected (pre-write fence, size
fence, ownership checks, chain verification), not prevented. If a process dies
while holding the lock mutex, all acquisitions of that lock fail with
`lock-mutex-blocked` until a human runs the TTY-only `agentkit log unlock`.
If the filesystem probe fails, no mutual exclusion is available and every
acquisition aborts. `kill(pid, 0)` returning `ESRCH` means the owner is dead on
every platform, macOS included; macOS never yields `pid-reused` in V1 and a
reused PID or unreadable identity is `ambiguous` and needs `log unlock`.

See [`docs/limitations.md`](limitations.md) for the full user-facing limitation
list and [`SECURITY.md`](../SECURITY.md) for vulnerability reporting.
