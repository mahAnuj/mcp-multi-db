import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  clampQueryLimit,
  DEFAULT_QUERY_LIMIT,
  HARD_MAX_ROWS,
  MAX_QUERY_LIMIT,
  validateReadOnlySql,
} from "../build/sql/validateReadOnly.js";

describe("clampQueryLimit", () => {
  it("defaults when no limit is given", () => {
    assert.equal(clampQueryLimit(undefined), DEFAULT_QUERY_LIMIT);
  });

  it("passes through an in-range limit", () => {
    assert.equal(clampQueryLimit(50), 50);
  });

  it("raises a too-small limit to 1", () => {
    assert.equal(clampQueryLimit(0), 1);
    assert.equal(clampQueryLimit(-10), 1);
  });

  it("caps a too-large limit at MAX_QUERY_LIMIT", () => {
    assert.equal(clampQueryLimit(99_999), MAX_QUERY_LIMIT);
  });

  it("floors fractional limits", () => {
    assert.equal(clampQueryLimit(12.9), 12);
  });

  it("uses configured bounds", () => {
    assert.equal(clampQueryLimit(undefined, { defaultRows: 250, maxRows: 2500 }), 250);
    assert.equal(clampQueryLimit(4000, { defaultRows: 250, maxRows: 2500 }), 2500);
  });

  it("never returns a default above the ceiling, or anything above the hard cap", () => {
    assert.equal(clampQueryLimit(undefined, { defaultRows: 500, maxRows: 100 }), 100);
    assert.equal(clampQueryLimit(1e9, { defaultRows: 1, maxRows: 1e9 }), HARD_MAX_ROWS);
  });
});

describe("validateReadOnlySql — allowed queries", () => {
  it("appends a LIMIT to a bare SELECT", () => {
    assert.equal(validateReadOnlySql("SELECT 1", 100), "SELECT 1 LIMIT 100");
  });

  it("is case-insensitive on the leading keyword", () => {
    assert.equal(
      validateReadOnlySql("select id from users", 25),
      "select id from users LIMIT 25",
    );
  });

  it("allows WITH (CTE) queries", () => {
    assert.equal(
      validateReadOnlySql("WITH x AS (SELECT 1) SELECT * FROM x", 10),
      "WITH x AS (SELECT 1) SELECT * FROM x LIMIT 10",
    );
  });

  it("strips a trailing semicolon before appending LIMIT", () => {
    assert.equal(validateReadOnlySql("SELECT 1;", 100), "SELECT 1 LIMIT 100");
  });

  it("returns EXPLAIN untouched (no LIMIT injected)", () => {
    assert.equal(
      validateReadOnlySql("EXPLAIN SELECT * FROM users", 100),
      "EXPLAIN SELECT * FROM users",
    );
  });
});

describe("validateReadOnlySql — LIMIT clamping", () => {
  it("keeps an existing LIMIT below the cap", () => {
    assert.equal(
      validateReadOnlySql("SELECT * FROM t LIMIT 5", 100),
      "SELECT * FROM t LIMIT 5",
    );
  });

  it("clamps an existing LIMIT above the effective max", () => {
    assert.equal(
      validateReadOnlySql("SELECT * FROM t LIMIT 99999", 1000),
      "SELECT * FROM t LIMIT 1000",
    );
  });
});

describe("validateReadOnlySql — rejected queries", () => {
  const cases: Array<[string, string]> = [
    ["empty string", "   "],
    ["INSERT", "INSERT INTO users VALUES (1)"],
    ["UPDATE", "UPDATE users SET name = 'x'"],
    ["DELETE", "DELETE FROM users"],
    ["DROP", "DROP TABLE users"],
    ["multiple statements", "SELECT 1; SELECT 2"],
    ["blocked keyword inside a single SELECT", "SELECT * FROM t WHERE id IN (DELETE FROM x)"],
    ["non-read leading keyword", "TRUNCATE users"],
  ];

  for (const [name, sql] of cases) {
    it(`rejects ${name}`, () => {
      assert.throws(() => validateReadOnlySql(sql, 100));
    });
  }
});

describe("validateReadOnlySql — writing a file on the database server", () => {
  for (const sql of [
    "SELECT * FROM t LIMIT 5 INTO OUTFILE '/tmp/x'",
    "SELECT id INTO OUTFILE '/tmp/x' FROM t",
    "select id into dumpfile '/tmp/x' from t",
    "SELECT id INTO/**/OUTFILE'/tmp/x' FROM t",
    "SELECT id INTO /*!50000OUTFILE '/tmp/x'*/ FROM t",
    "WITH x AS (SELECT 1) SELECT * FROM x INTO OUTFILE '/tmp/x'",
    "SELECT lo_export(1, '/tmp/x')",
    'SELECT "lo_export"(1, \'/tmp/x\')',
    "SELECT pg_file_write('x', 'y', false)",
  ]) {
    it(`refuses ${sql}`, () => {
      assert.throws(() => validateReadOnlySql(sql, 100), /write a file on the database server/);
    });
  }

  it("still allows columns whose name only contains one of the words", () => {
    assert.equal(
      validateReadOnlySql("SELECT outfile_name, my_dumpfile FROM t", 10),
      "SELECT outfile_name, my_dumpfile FROM t LIMIT 10",
    );
  });
});
