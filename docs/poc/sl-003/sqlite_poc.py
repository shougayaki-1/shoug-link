#!/usr/bin/env python3
"""SL-003: zero-network standard-library SQLite prototype; not a D1 test."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
import json
import sqlite3
from tempfile import TemporaryDirectory
from threading import Barrier
from time import perf_counter

FIXTURE = Path(__file__).resolve().parent
SCHEMA = (FIXTURE / "schema.sql").read_text(encoding="utf-8")
GRANT = (FIXTURE / "grant.sql").read_text(encoding="utf-8")
LOOKUP = """
SELECT l.id FROM domains d
JOIN public_urls p ON p.domain_id = d.id
JOIN links l ON l.id = p.link_id
WHERE d.hostname = ? AND p.normalized_slug = ?
"""

def connect(path):
    con = sqlite3.connect(path, timeout=15)
    con.execute("PRAGMA foreign_keys=ON")
    return con

def seed(con):
    con.executescript(SCHEMA)
    with con:
        con.executemany("INSERT INTO domains VALUES (?,?,?)", [
            ("public", "short.test", 1), ("alt", "other.test", 1),
        ])
        con.executemany("INSERT INTO links VALUES (?,1,'active',?,NULL,NULL)", (
            (str(i), f"https://target.test/{i}") for i in range(10_000)
        ))
        con.executemany("INSERT INTO public_urls VALUES (?,?,'public',?,1,1,NULL)", (
            (str(i), str(i), f"demo{i:05d}") for i in range(10_000)
        ))
        con.executemany("INSERT INTO link_versions VALUES (?,1,'active')", (
            (str(i),) for i in range(10_000)
        ))
        con.execute("INSERT INTO link_usage_limits VALUES ('0',10,0)")

def counts(con):
    return tuple(con.execute("SELECT count(*) FROM " + t).fetchone()[0] for t in (
        "links", "public_urls", "link_versions", "outbox_events",
    ))

def create(con, ident, domain, slug):
    con.execute("INSERT INTO links VALUES (?,1,'active',?,NULL,NULL)", (ident, "https://target.test/new"))
    con.execute("INSERT INTO public_urls VALUES (?,?,?,?,1,1,NULL)", (ident, ident, domain, slug))
    con.execute("INSERT INTO link_versions VALUES (?,1,'active')", (ident,))
    con.execute("INSERT INTO outbox_events VALUES (?,1,'create')", (ident,))

def integrity(con):
    assert con.execute("PRAGMA integrity_check").fetchone() == ("ok",)
    assert con.execute("PRAGMA foreign_key_check").fetchall() == []

def run(path):
    with closing(connect(path)) as con:
        con.execute("PRAGMA journal_mode=WAL")
        start = perf_counter()
        seed(con)
        seed_ms = (perf_counter() - start)*1000
        plan = [r[3] for r in con.execute("EXPLAIN QUERY PLAN " + LOOKUP, ("short.test", "demo00000"))]
        assert all("SEARCH" in q for q in plan) and len(plan) == 3, plan
        assert con.execute(LOOKUP, ("short.test", "demo00000")).fetchall() == [("0",)]
        with con:
            assert con.execute("UPDATE links SET revision=revision+1, status='deleted' WHERE id='1' AND revision=1").rowcount == 1
            con.execute("UPDATE public_urls SET deleted_at=1, enabled=0 WHERE id='1'")
        assert counts(con) == (10_000, 10_000, 10_001, 1)
        for slug in ("demo00000", "demo00001"):
            before = counts(con)
            try:
                with con:
                    create(con, "conflict", "public", slug)
                raise AssertionError("active or tombstoned slug was reused")
            except sqlite3.IntegrityError as e:
                assert e.sqlite_errorcode == sqlite3.SQLITE_CONSTRAINT_UNIQUE, e
            assert counts(con) == before
            assert con.execute("SELECT id FROM links WHERE id='conflict'").fetchall() == []
        with con:
            create(con, "cross-domain", "alt", "demo00001")
        baseline = counts(con)
        with con:
            assert con.execute("UPDATE links SET revision=revision+1, status='paused' WHERE id='1' AND revision=1").rowcount == 0
        assert counts(con) == baseline
        assert con.execute("SELECT revision,status FROM links WHERE id='1'").fetchone() == (2, "deleted")
        assert con.execute("SELECT revision,status FROM link_versions WHERE link_id='1' ORDER BY revision").fetchall() == [(1,"active"),(2,"deleted")]
        assert con.execute("SELECT revision,event_type FROM outbox_events WHERE link_id='1'").fetchall() == [(2,"change")]
        before_update = counts(con)
        try:
            with con:
                # An outbox conflict in the same commit must also undo the revision
                # and history writes, not merely leave the final statement on error.
                con.execute("INSERT INTO outbox_events VALUES ('0',2,'existing')")
                con.execute("UPDATE links SET revision=revision+1 WHERE id='0' AND revision=1")
            raise AssertionError("outbox conflict should abort the transaction")
        except sqlite3.IntegrityError as e:
            assert e.sqlite_errorcode == sqlite3.SQLITE_CONSTRAINT_PRIMARYKEY, e
        assert counts(con) == before_update
        assert con.execute("SELECT revision FROM links WHERE id='0'").fetchone() == (1,)
        assert con.execute("SELECT revision FROM link_versions WHERE link_id='0'").fetchall() == [(1,)]
        # No consumption when an ordinary state/time/revision check rejects the change.
        with con:
            con.execute("INSERT INTO link_usage_limits VALUES ('1',5,0)")
            con.execute("INSERT INTO link_usage_limits VALUES ('2',5,0)")
            con.execute("UPDATE links SET starts_at=5, expires_at=10 WHERE id='2'")
            assert con.execute(GRANT, ("1",2,1,1,"short.test","demo00001")).fetchall() == []
            assert con.execute(GRANT, ("2",1,4,4,"short.test","demo00002")).fetchall() == []
            assert con.execute(GRANT, ("2",1,10,10,"short.test","demo00002")).fetchall() == []
            assert con.execute(GRANT, ("0",2,0,0,"short.test","demo00000")).fetchall() == []
            assert con.execute("SELECT sum(used_count) FROM link_usage_limits").fetchone() == (0,)
        with closing(connect(":memory:")) as older:
            con.backup(older)
            with con:
                create(con, "recent", "public", "recent")
            barrier = Barrier(100)
            def parallel_grant(_):
                with closing(connect(path)) as conn:
                    barrier.wait(15)
                    with conn:
                        return conn.execute(GRANT, ("0",1,0,0,"short.test","demo00000")).fetchall()
            start = perf_counter()
            with ThreadPoolExecutor(max_workers=100) as pool:
                outcomes = list(pool.map(parallel_grant, range(100)))
            burst_ms = (perf_counter() - start)*1000
            granted = sorted(r[0][0] for r in outcomes if r)
            assert granted == list(range(1,11)), granted
            assert con.execute("SELECT used_count FROM link_usage_limits WHERE link_id='0'").fetchone() == (10,)
            integrity(older)
            assert older.execute(LOOKUP, ("short.test", "recent")).fetchall() == []
            assert older.execute("SELECT used_count FROM link_usage_limits WHERE link_id='0'").fetchone() == (0,)
            assert con.execute(LOOKUP, ("short.test", "recent")).fetchall() == [("recent",)]
            # Evidence of rewind; without independently verified completeness, the safe
            # operational action is to keep reservation writes AND limited redirects disabled.
        integrity(con)
        page_count = con.execute("PRAGMA page_count").fetchone()[0]
        page_size = con.execute("PRAGMA page_size").fetchone()[0]
        start = perf_counter()
        sql_dump = "\n".join(con.iterdump())
        dump_ms = (perf_counter() - start)*1000
        with closing(connect(":memory:")) as restored:
            # A fresh offline DB: defer FK checks while the dump orders table rows.
            start = perf_counter()
            restored.execute("PRAGMA foreign_keys=OFF")
            restored.executescript(sql_dump)
            restored.execute("PRAGMA foreign_keys=ON")
            restore_ms = (perf_counter() - start)*1000
            assert tuple(restored.iterdump()) == tuple(con.iterdump())
            integrity(restored)
            assert restored.execute(GRANT, ("0",1,0,0,"short.test","demo00000")).fetchall() == []
            assert restored.execute("SELECT deleted_at,enabled FROM public_urls WHERE id='1'").fetchone() == (1,0)
        print(json.dumps({
            "scope":"SQLite file + 100 local clients; no Worker/D1",
            "sqlite":sqlite3.sqlite_version, "seed_links":10_000, "seed_ms":round(seed_ms,2),
            "grant_attempts":len(outcomes), "grant_yes":len(granted), "grant_no":100-len(granted),
            "burst_elapsed_ms_local":round(burst_ms,2), "sqlite_logical_bytes":page_count*page_size,
            "sql_dump_bytes":len(sql_dump.encode()), "sql_dump_ms":round(dump_ms,2),
            "isolated_import_ms":round(restore_ms,2), "indexed_lookup_plan":plan,
            "checks":"active and tombstone conflict rollback; domain namespace; stale no effects; failed transition rollback; normal state/time guards; 100-way ceiling; snapshot rewind demonstrated; full recovered dump verified",
        }))

if __name__ == "__main__":
    with TemporaryDirectory(prefix="sl003-fixture-") as temp:
        run(Path(temp)/"synthetic.sqlite")

