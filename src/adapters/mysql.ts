import mysql from "mysql2/promise";
import type { SqlDatabasePort } from "../core/sqlDatabasePort.js";
import type {
  ColumnInfo,
  ColumnOrigin,
  ReadQueryOptions,
  ReadQueryOutcome,
  TableInfo,
} from "../core/types.js";
import { expandViews, mysqlHidesOrigins } from "../sql/queryShape.js";

const QUERY_TIMEOUT_MS = 30_000;

export class MysqlAdapter implements SqlDatabasePort {
  readonly kind = "sql" as const;
  readonly type = "mysql" as const;
  private readonly pool: mysql.Pool;

  constructor(
    readonly id: string,
    connectionString: string,
  ) {
    this.pool = mysql.createPool({
      uri: connectionString,
      connectionLimit: 3,
      waitForConnections: true,
    });
  }

  async listSchemas(): Promise<string[]> {
    const [rows] = await this.pool.query<mysql.RowDataPacket[]>(
      `SELECT SCHEMA_NAME AS schema_name
       FROM information_schema.SCHEMATA
       WHERE SCHEMA_NAME NOT IN ('information_schema', 'performance_schema', 'mysql', 'sys')
       ORDER BY SCHEMA_NAME`,
    );
    return rows.map((row) => String(row.schema_name));
  }

  async listTables(schema?: string): Promise<TableInfo[]> {
    const resolvedSchema = schema ?? (await this.currentSchema());
    const [rows] = await this.pool.query<mysql.RowDataPacket[]>(
      `SELECT TABLE_NAME AS table_name, TABLE_SCHEMA AS table_schema, TABLE_TYPE AS table_type
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = ?
         AND TABLE_TYPE IN ('BASE TABLE', 'VIEW')
       ORDER BY TABLE_NAME`,
      [resolvedSchema],
    );

    return rows.map((row) => ({
      name: String(row.table_name),
      schema: String(row.table_schema),
      type: String(row.table_type) === "VIEW" ? "view" : "table",
    }));
  }

  async describeTable(table: string, schema?: string): Promise<ColumnInfo[]> {
    const resolvedSchema = schema ?? (await this.currentSchema());
    const [columns] = await this.pool.query<mysql.RowDataPacket[]>(
      `SELECT COLUMN_NAME AS column_name, DATA_TYPE AS data_type, IS_NULLABLE AS is_nullable
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
       ORDER BY ORDINAL_POSITION`,
      [resolvedSchema, table],
    );

    const [keys] = await this.pool.query<mysql.RowDataPacket[]>(
      `SELECT COLUMN_NAME AS column_name
       FROM information_schema.KEY_COLUMN_USAGE
       WHERE TABLE_SCHEMA = ?
         AND TABLE_NAME = ?
         AND CONSTRAINT_NAME = 'PRIMARY'`,
      [resolvedSchema, table],
    );

    const primaryKeys = new Set(keys.map((row) => String(row.column_name)));

    return columns.map((row) => ({
      name: String(row.column_name),
      type: String(row.data_type),
      nullable: String(row.is_nullable) === "YES",
      isPrimaryKey: primaryKeys.has(String(row.column_name)),
    }));
  }

  async executeReadQuery(
    sql: string,
    limit: number,
    options: ReadQueryOptions = {},
  ): Promise<ReadQueryOutcome> {
    if (options.onPlan) {
      // Config load refuses a MySQL table policy; this guards the invariant.
      throw new Error("Table policies are not supported for MySQL.");
    }
    const timeoutMs = Math.min(options.timeoutMs ?? QUERY_TIMEOUT_MS, QUERY_TIMEOUT_MS);
    const connection = await this.pool.getConnection();
    try {
      await connection.query(`SET SESSION MAX_EXECUTION_TIME = ${Math.floor(timeoutMs)}`);
      // Run inside a read-only transaction so the database itself rejects any
      // write, even one the SQL-text guard cannot detect (e.g. a SELECT calling
      // a stored function with side effects). ROLLBACK discards any state.
      await connection.query("START TRANSACTION READ ONLY");
      try {
        const views = options.withOrigins ? await readViews(connection) : [];
        const [rows, fields] = await connection.query(sql);
        const resultRows = Array.isArray(rows) ? (rows as mysql.RowDataPacket[]) : [];
        const fieldList = Array.isArray(fields) ? fields : [];
        const columns = fieldList.length > 0
          ? fieldList.map((field) => field.name)
          : Object.keys(resultRows[0] ?? {});
        const outcome: ReadQueryOutcome = toQueryResult(columns, resultRows, limit);
        if (options.withOrigins) {
          // orgTable/orgName survive a plain alias. A computed column has neither.
          // They are wrong for a derived table, and a view's column names the
          // view, so those origins are marked uncertain.
          const viewNames = new Set(views.map((v) => `${v.schema}.${v.name}`.toLowerCase()));
          const hidden = mysqlHidesOrigins(sql);
          outcome.origins = fieldList.map((f): ColumnOrigin | null => {
            if (!f.orgTable || !f.orgName) return null;
            const table = `${f.db}.${f.orgTable}`;
            const uncertain = hidden || viewNames.has(table.toLowerCase());
            return { table, column: f.orgName, ...(uncertain ? { uncertain } : {}) };
          });
          outcome.source = expandViews(sql, views);
        }
        return outcome;
      } finally {
        await connection.query("ROLLBACK");
      }
    } finally {
      // User variables outlive the transaction: `@a := email` in one query, then
      // `SELECT @a` in the next. With redaction on, a connection that may hold
      // one is not reused.
      if (options.withOrigins && /@|LAST_INSERT_ID/i.test(sql)) connection.destroy();
      else connection.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private async currentSchema(): Promise<string> {
    const [rows] = await this.pool.query<mysql.RowDataPacket[]>(
      "SELECT DATABASE() AS db",
    );
    const db = rows[0]?.db;
    if (!db) {
      throw new Error("MySQL connection has no default database selected.");
    }
    return String(db);
  }
}

/** Every view the login can see. The definition is empty without SHOW VIEW. */
async function readViews(
  connection: mysql.PoolConnection,
): Promise<Array<{ schema: string; name: string; definition: string | null }>> {
  const [rows] = await connection.query<mysql.RowDataPacket[]>(
    `SELECT TABLE_SCHEMA AS s, TABLE_NAME AS n, VIEW_DEFINITION AS d
     FROM information_schema.VIEWS
     WHERE TABLE_SCHEMA <> 'sys'`,
  );
  return rows.map((r) => ({ schema: String(r.s), name: String(r.n), definition: r.d ? String(r.d) : null }));
}

function toQueryResult(
  columns: string[],
  rows: mysql.RowDataPacket[],
  limit: number,
): ReadQueryOutcome {
  // Cap fetched rows at `limit` whatever the SQL said (a subquery's LIMIT, an
  // unusual literal): the SQL LIMIT is an optimisation, this is the guarantee.
  const normalizedRows = rows.slice(0, limit).map((row) => ({ ...row }));
  return {
    columns,
    rows: normalizedRows,
    rowCount: normalizedRows.length,
    truncated: normalizedRows.length >= limit,
  };
}
