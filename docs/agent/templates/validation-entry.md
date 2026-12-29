# Validation Entry Template

Append only observations from commands actually run (copy into
`docs/agent/VALIDATION.md`).

## YYYY-MM-DD — <change/task> (`<branch>` @ `<HEAD>` + uncommitted changes)

- **Environment:** Linux `<uname -r>`, Node `<version>`, pnpm `<version>`,
  temp `HOME`/XDG isolation.
- **Commands run:**
  - `pnpm install --frozen-lockfile` — exit/result:
  - `pnpm typecheck` — exit/result:
  - `pnpm lint` — exit/result:
  - `pnpm depcheck` — exit/result:
  - `pnpm test` — exit/result (files/tests):
  - `pnpm build` — exit/result:
- **Notes / failures / follow-ups:**
