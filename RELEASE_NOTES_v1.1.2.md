# v1.1.2 — Security fixes: column redaction, table policies, file writes

**Update if you use `policy.columns.redact` or `policy.tables`, or if your
database login is a superuser or has MySQL's `FILE` privilege.** Read-only was
not affected: none of this could change table data.

## Fixed

- **Redacted columns could be read.** A query could return a redacted value
  under another column's name:
  - SQLite: through a `UNION`, at the top level or in a subquery, CTE or view.
  - MySQL: through a renamed subquery, a CTE, a view, a `UNION` or `TABLE`, or a
    user variable read in a later query.
  - PostgreSQL: through functions that read a table named in a string
    (`table_to_xml`, `query_to_xml`, `ts_stat`), and through `pg_stats`.
- **PostgreSQL table policies could be passed** with the same functions.
- **A `SELECT` could write a file on the database server** when the login was
  allowed to: `INTO OUTFILE` / `INTO DUMPFILE` on MySQL, `lo_export` and
  `pg_file_write` on PostgreSQL. A read-only transaction doesn't stop these.

The SQLite `UNION` problem was reported privately. Thank you.

## What changes for you

On a database with redacted columns, some harmless queries are now refused with
a reason, because their columns cannot be traced: a `UNION`, and on MySQL a CTE,
a view or a subquery in `FROM`, or a computed column such as `count(*)`, when the
query touches a table with redacted columns. Plain selects, joins and
`IN (SELECT ...)` work as before. Without a policy, only the file-writing
functions and PostgreSQL's `U&"..."` identifiers are newly refused.

## Verified

- 130 tests, against SQLite, PostgreSQL 16 and MySQL 8. The new ones fail on
  v1.1.1.
- More than 30,000 random queries against the three databases: none returned a
  redacted value. The same kind of run on v1.1.1 found hundreds.

**Diff**: https://github.com/mahAnuj/mcp-multi-db/compare/v1.1.1...v1.1.2
