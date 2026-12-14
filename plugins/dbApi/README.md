<!-- ital8doc v1-1 · tipo: README · lang: en · stub -->
> 🌐 Documentation is currently maintained in Italian → see [`README.it.md`](./README.it.md). The English edition will be filled in at release.

# dbApi

**Database access for ital8cms.** Three engines — **SQLite**, **PostgreSQL**,
**MariaDB** — and every plugin gets a data space of its own (`dbPluginSpace`).

Ships disabled (`active: 0`): ital8cms requires no DBMS, and core data stays in
JSON5 files. Enable it when a plugin actually needs it.

- decisions and scope → [`SPEC.it.md`](./SPEC.it.md)
- internals and tuning → [`EXPLAIN.it.md`](./EXPLAIN.it.md)

## What it deliberately does not do

Not an ORM · does not translate SQL between dialects · not a query builder · not
used inside `.ejs` templates · does not switch engines once chosen · does not check
the table schema at boot.

A plugin declares the engines it is tested on (`dbEngines`) and writes SQL for
them. Parameter placeholders are always `?` — the one conversion dbApi performs,
because it is the only purely cosmetic difference between the three dialects.

## No compiler needed

`pg` and `mysql2` are pure JavaScript. `better-sqlite3` ships eight ready-made
N-API binaries (measured: 1.3 s to install, no `node-gyp`). Where it has no
prebuilt binary — 32-bit ARM, FreeBSD, 32-bit x86 — dbApi falls back
automatically to Node's built-in `node:sqlite`.

> Recompiling `better-sqlite3` is possible (59 s, measured) and serves **platform
> coverage, not speed**: `npm run build-release` reuses the same build options as
> the shipped binaries. See [`README.it.md`](./README.it.md) for the benchmark.
