# Security policy

Agentkit is a local, offline-first verification and policy layer around coding
agents. Its security model, honest guarantees and explicit non-guarantees are
documented in [`docs/threat-model.md`](docs/threat-model.md) and
[`docs/limitations.md`](docs/limitations.md). Please read those before
reporting: several properties are documented limitations rather than
vulnerabilities.

## Supported versions

| Version | Supported | Platform |
|---|---|---|
| `0.1.x` | Yes (current release line) | Linux (gating); macOS untested/non-gating |
| `< 0.1` | No | — |

Windows is not supported. Only the latest `0.1.x` release receives security
fixes; pre-1.0 storage formats and behavior may change between minor releases.

## How to report a vulnerability

Please report suspected vulnerabilities **privately** — do not open a public
issue with exploit details, secrets, private logs or repository contents.

1. Use GitHub private vulnerability reporting for
   [`Achraf-Rejouan/agentkit`](https://github.com/Achraf-Rejouan/agentkit/security/advisories/new)
   (Security → Report a vulnerability).
2. If private reporting is unavailable, open a minimal public issue asking the
   maintainer for a private channel; include no vulnerability details until a
   private channel is established.

Useful report contents: affected version (`agentkit --version`), platform and
Node version, a minimal reproduction in an isolated temp `HOME`/`XDG`/repo,
the expected vs observed behavior, and the security guarantee you believe is
violated (cite the spec section or `docs/threat-model.md`). Redact secrets,
tokens and personal paths from logs.

This is a pre-1.0 project maintained on a best-effort basis; no response-time
or bounty commitment is made.

## Scope

**In scope** (please report):

- Violations of the documented guarantees in `docs/threat-model.md` and
  `PROJECT_SPEC.md` §13, for example:
  - a repository-defined check running without a valid local trust approval;
  - tampered logs, ledger or trust chains accepted as valid, or the chain
    failing to detect accidental/simple edits it claims to detect;
  - a denied Guard/pre-tool decision failing to block when a rule matches and
    the agent honors the block signal;
  - `doctor` reporting `verified` without a matching canary `BlockStatus`, or
    stale status after an agent version change not being reported;
  - secrets, raw prompts/transcripts, file contents or absolute paths stored
    where the privacy model says they are never stored;
  - lock/mutex acquisition proceeding when it should fail, or a hook blocking
    incorrectly due to a lock assumption violation;
  - tarball/package contents leaking fixture, state, progress, `.opencode` or
    test files, or install scripts doing unexpected work;
  - command injection or unintended shell/option execution in agentkit's
    hardened Git helper, Guard parser or generated plugin beyond documented
    limits.
- Code execution or privilege issues introduced by agentkit's own code
  running outside the documented project-code execution model.

**Out of scope** (documented limitations unless a new variant breaks a stated
guarantee):

- Checks executing agent-written or project code unsandboxed, and any
  consequences of what trusted checks do (top limitation).
- A same-user adversary rewriting logs, ledger, salt, trust store or state
  directory, or approving trust with a TTY they can access.
- Prompt injection, malicious agents/skills, or containment/escape from the
  agent itself; agentkit is not a sandbox.
- Indirect execution (`scripts`, `make`, `bash -c`, shell expansion) and
  unhooked tools not being prevented.
- OpenCode completion not being a hard block (it is a bounded re-prompt; the
  Git `pre-commit` hook is the hard backstop).
- Hook launch failures failing open when no wrapper applies, or agents that
  ignore block signals.
- Best-effort redaction misses, low-entropy environment-value digests guessable
  with the salt, or other documented privacy limits.
- Unsupported platforms (Windows, untested macOS behavior) and non-gating
  macOS flakes.
- Vulnerabilities in user-configured checks, Node.js, OpenCode, or other
  third-party dependencies without an agentkit-specific flaw.
- Denial of service caused by intentionally expensive trusted check commands.

When in doubt, report privately and we can classify together.
