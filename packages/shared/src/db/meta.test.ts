import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { META_KEYS } from "../types.js";
import { getMeta, setMeta } from "./meta.js";
import { makeTempDb, type TempDbHandle } from "./test-helpers.js";

describe("meta store", () => {
  let h: TempDbHandle;

  beforeEach(() => {
    h = makeTempDb();
  });

  afterEach(() => {
    h.cleanup();
  });

  it("returns undefined for an unknown key", () => {
    expect(getMeta(h.db, "nope")).toBeUndefined();
  });

  it("sets and reads a value", () => {
    setMeta(h.db, META_KEYS.daemonHeartbeatAt, "2026-08-13T10:00:00.000Z");
    expect(getMeta(h.db, META_KEYS.daemonHeartbeatAt)).toBe("2026-08-13T10:00:00.000Z");
  });

  it("upserts an existing key instead of failing on the primary key", () => {
    setMeta(h.db, META_KEYS.daemonPid, "111");
    setMeta(h.db, META_KEYS.daemonPid, "222");
    expect(getMeta(h.db, META_KEYS.daemonPid)).toBe("222");
    const count = h.db.prepare("SELECT COUNT(*) AS n FROM meta WHERE key = ?").get(
      META_KEYS.daemonPid,
    ) as { n: number };
    expect(count.n).toBe(1);
  });

  it("keeps distinct keys independent", () => {
    setMeta(h.db, META_KEYS.daemonStartedAt, "a");
    setMeta(h.db, META_KEYS.lastScheduledAt, "b");
    expect(getMeta(h.db, META_KEYS.daemonStartedAt)).toBe("a");
    expect(getMeta(h.db, META_KEYS.lastScheduledAt)).toBe("b");
  });

  it("stores empty strings and unicode verbatim", () => {
    setMeta(h.db, "empty", "");
    setMeta(h.db, "unicode", "héllo — 🫀");
    expect(getMeta(h.db, "empty")).toBe("");
    expect(getMeta(h.db, "unicode")).toBe("héllo — 🫀");
  });

  it("does not clobber the schema version written by migrate()", () => {
    expect(getMeta(h.db, META_KEYS.schemaVersion)).toBe("1");
    setMeta(h.db, META_KEYS.daemonHeartbeatAt, "x");
    expect(getMeta(h.db, META_KEYS.schemaVersion)).toBe("1");
  });

  it("persists across close and reopen", () => {
    setMeta(h.db, META_KEYS.daemonStartedAt, "2026-08-13T10:00:00.000Z");
    const db2 = h.reopen();
    expect(getMeta(db2, META_KEYS.daemonStartedAt)).toBe("2026-08-13T10:00:00.000Z");
  });
});
