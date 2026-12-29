// Questions about a query's shape that the engines' result metadata gets wrong.
//
// Column redaction trusts the origin the driver reports for a result column.
// For some shapes that origin names only one of several sources, or is simply
// wrong. The checks here say when NOT to trust it. They read the raw text,
// strings and comments included, so they can only err towards refusing.

// A keyword as an engine would tokenise it. A digit may touch it on the left:
// MySQL reads "0.0UNION" as two tokens, and runs the text of /*!50000UNION */.
const keyword = (words: string, flags = "i"): RegExp =>
  new RegExp(`(?<![A-Za-z_$])(?:${words})(?![A-Za-z0-9_$])`, flags);

const COMPOUND = keyword("UNION|INTERSECT|EXCEPT");
const MYSQL_DERIVED = keyword("UNION|INTERSECT|EXCEPT|WITH|TABLE|VALUES|LATERAL|JSON_TABLE");
const COMMENT = /\/\*|--|#/;

/** Does the text mention this identifier? Matches quoted and qualified uses too. */
export function mentions(text: string, identifier: string): boolean {
  const name = identifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![A-Za-z_$])${name}(?![A-Za-z0-9_$])`, "i").test(text);
}

/** A set operation anywhere: its columns have one source per arm, metadata names one. */
export function hasSetOperation(sql: string): boolean {
  return COMPOUND.test(sql);
}

/**
 * MySQL merges a derived table into the outer query and then reports the
 * ALIAS as the original column name: `SELECT name FROM (SELECT ssn AS name
 * FROM users) t` comes back as users.name. True when the query has anything
 * but plain tables in a FROM. A subquery used as a value list or a comparison
 * (IN, EXISTS, ANY, ALL, =, <, >) adds no columns, so it is fine.
 */
export function mysqlHidesOrigins(sql: string): boolean {
  if (MYSQL_DERIVED.test(sql)) return true;
  const selects = [...sql.matchAll(keyword("SELECT", "gi"))].slice(1);
  if (selects.length === 0) return false;
  if (COMMENT.test(sql)) return true; // a comment could fake the prefix below
  return selects.some(
    (m) => !/(?:\b(?:IN|EXISTS|ANY|ALL|SOME)|[=<>])\s*\(\s*$/i.test(sql.slice(0, m.index)),
  );
}

/**
 * The query text plus the definition of every view it reaches, however deep,
 * so a check on the text also sees what a view hides. `complete` is false when
 * a view it reaches has no readable definition.
 */
export function expandViews(
  sql: string,
  views: Array<{ name: string; definition: string | null }>,
): { text: string; complete: boolean } {
  let text = sql;
  let complete = true;
  let pending = views;
  for (;;) {
    // A name with a quote in it is written differently in SQL; assume it is used.
    const hit = pending.filter((v) => /["'`\]]/.test(v.name) || mentions(text, v.name));
    if (hit.length === 0) return { text, complete };
    pending = pending.filter((v) => !hit.includes(v));
    for (const v of hit) {
      if (v.definition) text += `\n${v.definition}`;
      else complete = false;
    }
  }
}
