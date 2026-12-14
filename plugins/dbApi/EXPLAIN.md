<!-- ital8doc v1-1 · tipo: EXPLAIN · lang: en · stub -->
> 🌐 Documentation is currently maintained in Italian → see [`EXPLAIN.it.md`](./EXPLAIN.it.md). The English edition will be filled in at release.

# dbApi — internals

Why it is built this way, and how to tune it. For day-to-day use see
[`README.it.md`](./README.it.md); for the decisions and their scope see
[`SPEC.it.md`](./SPEC.it.md).

Highlights covered in the Italian edition:

- the internal driver contract, and why `isAvailable()` really loads the module
- the SQLite fallback (`better-sqlite3` → `node:sqlite`) and the two `node:sqlite`
  pitfalls it isolates (spread parameters, `DatabaseSync` → `Database`)
- why transactions are hand-rolled instead of using `db.transaction()`
- what `dbPluginSpace` actually does on each engine, and why MariaDB needs a prefix
- how an unsupported plugin ends up `incomplete` without a new core hook
- why `tableName()` is mandatory even though it is currently an identity function
- ordered shutdown, and its one-process limit
