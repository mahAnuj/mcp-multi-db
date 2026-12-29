import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import mysql from "mysql2/promise";
import { DatabaseRegistry } from "../build/adapters/registry.js";
import { DatabaseService } from "../build/services/databaseService.js";

// Runs only when MCP_TEST_MYSQL_URL points at a disposable MySQL 8 server on
// which the login may create a database; skipped otherwise. MySQL has no usable
// plan and reports wrong origins for derived tables and views, so redaction
// there needs its own proof.
const url = process.env.MCP_TEST_MYSQL_URL;

describe("redaction on MySQL (integration)", { skip: !url && "set MCP_TEST_MYSQL_URL" }, () => {
  const name = `gov_${process.pid}`;
  let admin: mysql.Connection;
  let service: DatabaseService;

  before(async () => {
    admin = await mysql.createConnection({ uri: url, multipleStatements: true });
    await admin.query(`
      CREATE DATABASE ${name}; USE ${name};
      CREATE TABLE accounts (id INT PRIMARY KEY, name VARCHAR(50), email VARCHAR(50));
      CREATE TABLE deals (id INT PRIMARY KEY, account_id INT, title VARCHAR(50));
      CREATE VIEW plain_view AS SELECT * FROM accounts;
      CREATE VIEW renamed_view AS SELECT id, email AS contact FROM accounts;
      CREATE VIEW outer_view AS SELECT contact AS c FROM renamed_view;
      CREATE VIEW deal_view AS SELECT title AS t FROM deals;
      INSERT INTO accounts VALUES (1, 'Ada', 'ada@example.com');
      INSERT INTO deals VALUES (1, 1, 'First'), (2, 1, 'Second');
    `);
    const db = new URL(url!);
    db.pathname = `/${name}`;
    service = new DatabaseService(
      new DatabaseRegistry([
        { id: "my", type: "mysql", connectionString: db.toString(), policy: { columns: { redact: ["accounts.email"] } } },
      ]),
    );
  });

  after(async () => {
    await service.close();
    await admin.query(`DROP DATABASE ${name}`);
    await admin.end();
  });

  const columns = (e: unknown) => (e as { rule?: string }).rule === "columns";

  it("redacts a selected, aliased or starred column", async () => {
    const r = await service.runQuery("my", "SELECT a.name, a.email AS e FROM accounts a");
    assert.deepEqual({ ...r.rows[0] }, { name: "Ada", e: "[redacted]" });
    const star = await service.runQuery("my", "SELECT * FROM accounts");
    assert.equal(star.rows[0].email, "[redacted]");
  });

  for (const [label, sql] of [
    ["a renamed subquery", "SELECT name FROM (SELECT email AS name FROM accounts) t"],
    ["a comment posing as IN", "SELECT name FROM -- IN\n (SELECT email AS name FROM accounts) t"],
    ["a CTE with renamed columns", "WITH t(a, b, c) AS (SELECT * FROM accounts) SELECT c FROM t"],
    ["a computed column over that CTE", "WITH t(a, b, c) AS (SELECT * FROM accounts) SELECT concat(c, '') AS x FROM t"],
    ["TABLE in a FROM", "SELECT c FROM (TABLE accounts) AS t(a, b, c)"],
    ["a UNION with SELECT *", "SELECT id, title, title AS b FROM deals WHERE id = 0 UNION ALL SELECT * FROM accounts"],
    ["a UNION with TABLE", "SELECT 1, 2, 3 UNION TABLE accounts"],
    ["a view that renames it", "SELECT contact FROM renamed_view"],
    ["a computed column over that view", "SELECT concat(contact, '') AS x FROM renamed_view"],
    ["a view of a view", "SELECT c FROM outer_view"],
    ["a lateral subquery", "SELECT l.name FROM accounts a JOIN LATERAL (SELECT a.email AS name) l"],
  ] as const) {
    it(`never shows a redacted value through ${label}`, async () => {
      await assert.rejects(service.runQuery("my", sql), columns);
    });
  }

  it("does not carry a value to the next query in a user variable", async () => {
    await service.runQuery("my", "SELECT name FROM accounts WHERE (@leak := email) IS NOT NULL");
    const r = await service.runQuery("my", "SELECT @leak AS v");
    assert.equal(r.rows[0].v, null);
  });

  it("still answers joins, IN subqueries, and anything over tables with nothing redacted", async () => {
    const q = async (sql: string) => (await service.runQuery("my", sql)).rows.map((row) => ({ ...row }));
    assert.deepEqual(await q("SELECT a.name, d.title FROM accounts a JOIN deals d ON d.account_id = a.id WHERE d.id = 1"), [
      { name: "Ada", title: "First" },
    ]);
    assert.deepEqual(await q("SELECT name FROM accounts WHERE id IN (SELECT account_id FROM deals)"), [{ name: "Ada" }]);
    assert.deepEqual(await q("SELECT count(*) AS n FROM deals"), [{ n: 2 }]);
    assert.deepEqual(await q("SELECT t FROM deal_view WHERE t = 'First'"), [{ t: "First" }]);
    assert.deepEqual(await q("SELECT x FROM (SELECT title AS x FROM deals WHERE id = 2) d"), [{ x: "Second" }]);
  });
});
