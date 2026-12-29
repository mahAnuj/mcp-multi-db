# v1.1.3 — SQLite works again with npm 12

## Fixed

- With npm 12, the newest npm, SQLite databases failed with "Could not locate
  the bindings file". npm 12 doesn't run install scripts, and better-sqlite3
  fetched its binary in one. Version 13 of better-sqlite3 brings the binary with
  it, so nothing has to run at install. PostgreSQL and MySQL were not affected.

## What changes for you

- Node 22 or newer is needed. Node 20 stopped getting updates in April 2026.
- The download is larger, because it holds SQLite for every platform.

On an older version of this package, adding `--allow-scripts=better-sqlite3`
before the package name in the `npx` arguments also fixes it.

## Verified

- A fresh `npx` install reads a SQLite file on npm 11 and npm 12. CI now checks
  both.
- All 130 tests pass on Node 22 and 24, with SQLite, PostgreSQL 16 and MySQL 8.

**Diff**: https://github.com/mahAnuj/mcp-multi-db/compare/v1.1.2...v1.1.3
