# v1.1.2 — Refuse queries that write files on the database server

Security fix. Update if your database login is a superuser or has MySQL's
`FILE` privilege.

## Fixed

- A `SELECT` could write a file on the database server when the login was
  allowed to: `INTO OUTFILE` / `INTO DUMPFILE` on MySQL, `lo_export` and
  `pg_file_write` on PostgreSQL. A read-only transaction doesn't stop these,
  because no table changes. They are now refused before the query runs, also
  when hidden in a comment.

Table data could not be changed this way. A login with only `SELECT` was never
affected, and stays the recommended set-up (SECURITY.md).

## Verified

- On MySQL 8.0 and PostgreSQL 16: v1.1.1 writes the file, v1.1.2 refuses, and
  ordinary queries still answer.
- All tests pass, including the PostgreSQL integration tests.

**Diff**: https://github.com/mahAnuj/mcp-multi-db/compare/v1.1.1...v1.1.2
