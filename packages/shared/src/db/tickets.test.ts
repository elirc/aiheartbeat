import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPulse } from "./pulses.js";
import {
  closeTicket,
  commentTicket,
  countTickets,
  createTicket,
  getTicketByKey,
  listTicketEvents,
  listTickets,
  updateTicket,
} from "./tickets.js";
import { isoClock, makeTempDb, T0, T1, T2, T3, type TempDbHandle } from "./test-helpers.js";

describe("ticket store", () => {
  let h: TempDbHandle;

  beforeEach(() => {
    h = makeTempDb();
  });

  afterEach(() => {
    h.cleanup();
  });

  describe("createTicket", () => {
    it("assigns key PL-<id> at insert and applies defaults", () => {
      const t = createTicket(h.db, { title: "First" }, undefined, isoClock(T0));
      expect(t.id).toBe(1);
      expect(t.key).toBe("PL-1");
      expect(t.title).toBe("First");
      expect(t.body).toBe("");
      expect(t.status).toBe("open");
      expect(t.priority).toBe("medium");
      expect(t.labels).toEqual([]);
      expect(t.createdByPulseId).toBeNull();
      expect(t.createdAt).toBe(T0);
      expect(t.updatedAt).toBe(T0);
      expect(t.closedAt).toBeNull();
    });

    it("keys stay in step with ids across multiple inserts", () => {
      const a = createTicket(h.db, { title: "a" }, undefined, isoClock(T0));
      const b = createTicket(h.db, { title: "b" }, undefined, isoClock(T0));
      expect(a.key).toBe("PL-1");
      expect(b.key).toBe("PL-2");
      expect(getTicketByKey(h.db, "PL-2")?.title).toBe("b");
    });

    it("round-trips labels as JSON and records the creating pulse", () => {
      const pulse = createPulse(h.db, "manual", isoClock(T0));
      const t = createTicket(
        h.db,
        { title: "T", body: "B", priority: "critical", labels: ["bug", "ci/cd", "with \"quotes\""] },
        pulse.id,
        isoClock(T0),
      );
      expect(t.labels).toEqual(["bug", "ci/cd", 'with "quotes"']);
      expect(t.createdByPulseId).toBe(pulse.id);
      expect(t.priority).toBe("critical");
      // survives close/reopen
      const db2 = h.reopen();
      expect(getTicketByKey(db2, t.key)?.labels).toEqual(["bug", "ci/cd", 'with "quotes"']);
    });

    it("writes a 'created' event with the pulse id", () => {
      const pulse = createPulse(h.db, "manual", isoClock(T0));
      const t = createTicket(h.db, { title: "T" }, pulse.id, isoClock(T1));
      const events = listTicketEvents(h.db, t.id);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        ticketId: t.id,
        pulseId: pulse.id,
        kind: "created",
        createdAt: T1,
      });
    });
  });

  describe("updateTicket", () => {
    it("returns undefined for an unknown key", () => {
      expect(updateTicket(h.db, "PL-99", { title: "x" })).toBeUndefined();
    });

    it("updates fields, bumps updated_at, and writes an 'updated' event", () => {
      const t = createTicket(h.db, { title: "old" }, undefined, isoClock(T0));
      const updated = updateTicket(
        h.db,
        t.key,
        { title: "new", body: "body", priority: "high" },
        undefined,
        isoClock(T1),
      );
      expect(updated).toMatchObject({
        title: "new",
        body: "body",
        priority: "high",
        status: "open",
        updatedAt: T1,
        createdAt: T0,
      });
      const events = listTicketEvents(h.db, t.id);
      expect(events.map((e) => e.kind)).toEqual(["created", "updated"]);
      expect(events[1]?.detail).toBe("title, body, priority");
    });

    it("emits 'status_changed' with old -> new detail on status change", () => {
      const t = createTicket(h.db, { title: "t" }, undefined, isoClock(T0));
      updateTicket(h.db, t.key, { status: "in_progress" }, undefined, isoClock(T1));
      const events = listTicketEvents(h.db, t.id);
      expect(events.map((e) => e.kind)).toEqual(["created", "status_changed"]);
      expect(events[1]?.detail).toBe("open -> in_progress");
      expect(getTicketByKey(h.db, t.key)?.status).toBe("in_progress");
      expect(getTicketByKey(h.db, t.key)?.updatedAt).toBe(T1);
    });

    it("emits both events when status and fields change together", () => {
      const t = createTicket(h.db, { title: "t" }, undefined, isoClock(T0));
      updateTicket(h.db, t.key, { status: "blocked", title: "t2" }, undefined, isoClock(T1));
      const kinds = listTicketEvents(h.db, t.id).map((e) => e.kind);
      expect(kinds).toContain("status_changed");
      expect(kinds).toContain("updated");
      expect(kinds).toHaveLength(3); // created + the two above
    });

    it("is a no-op (no event, no updated_at bump) for an empty or same-status patch", () => {
      const t = createTicket(h.db, { title: "t" }, undefined, isoClock(T0));
      const same1 = updateTicket(h.db, t.key, {}, undefined, isoClock(T1));
      const same2 = updateTicket(h.db, t.key, { status: "open" }, undefined, isoClock(T2));
      expect(same1?.updatedAt).toBe(T0);
      expect(same2?.updatedAt).toBe(T0);
      expect(listTicketEvents(h.db, t.id)).toHaveLength(1); // just 'created'
    });

    it("sets closed_at when status moves to done and clears it on reopen", () => {
      const t = createTicket(h.db, { title: "t" }, undefined, isoClock(T0));
      updateTicket(h.db, t.key, { status: "done" }, undefined, isoClock(T1));
      expect(getTicketByKey(h.db, t.key)?.closedAt).toBe(T1);
      updateTicket(h.db, t.key, { status: "open" }, undefined, isoClock(T2));
      const reopened = getTicketByKey(h.db, t.key);
      expect(reopened?.status).toBe("open");
      expect(reopened?.closedAt).toBeNull();
    });

    it("records the mutating pulse id on events", () => {
      const pulse = createPulse(h.db, "schedule", isoClock(T0));
      const t = createTicket(h.db, { title: "t" }, undefined, isoClock(T0));
      updateTicket(h.db, t.key, { title: "t2" }, pulse.id, isoClock(T1));
      const events = listTicketEvents(h.db, t.id);
      expect(events[1]?.pulseId).toBe(pulse.id);
    });
  });

  describe("commentTicket", () => {
    it("writes a 'commented' event with the body and bumps updated_at", () => {
      const t = createTicket(h.db, { title: "t" }, undefined, isoClock(T0));
      expect(commentTicket(h.db, t.key, "a comment", undefined, isoClock(T1))).toBe(true);
      const events = listTicketEvents(h.db, t.id);
      expect(events.map((e) => e.kind)).toEqual(["created", "commented"]);
      expect(events[1]?.detail).toBe("a comment");
      expect(getTicketByKey(h.db, t.key)?.updatedAt).toBe(T1);
    });

    it("returns false for an unknown key and writes nothing", () => {
      expect(commentTicket(h.db, "PL-99", "x")).toBe(false);
    });
  });

  describe("closeTicket", () => {
    it("closes as done: status, closed_at, updated_at, 'closed' event", () => {
      const t = createTicket(h.db, { title: "t" }, undefined, isoClock(T0));
      const closed = closeTicket(h.db, t.key, "done", undefined, undefined, isoClock(T1));
      expect(closed).toMatchObject({ status: "done", closedAt: T1, updatedAt: T1 });
      const events = listTicketEvents(h.db, t.id);
      expect(events.map((e) => e.kind)).toEqual(["created", "closed"]);
      expect(events[1]?.detail).toBe("done");
    });

    it("closes as wont_do with a comment: 'commented' then 'closed' events", () => {
      const pulse = createPulse(h.db, "manual", isoClock(T0));
      const t = createTicket(h.db, { title: "t" }, undefined, isoClock(T0));
      const closed = closeTicket(h.db, t.key, "wont_do", "not worth it", pulse.id, isoClock(T1));
      expect(closed?.status).toBe("wont_do");
      const events = listTicketEvents(h.db, t.id);
      expect(events.map((e) => e.kind)).toEqual(["created", "commented", "closed"]);
      expect(events[1]?.detail).toBe("not worth it");
      expect(events[1]?.pulseId).toBe(pulse.id);
      expect(events[2]?.detail).toBe("wont_do");
    });

    it("returns undefined for an unknown key", () => {
      expect(closeTicket(h.db, "PL-99", "done")).toBeUndefined();
    });
  });

  describe("listTickets / countTickets / listTicketEvents", () => {
    it("orders by updated_at desc and filters by statuses", () => {
      const a = createTicket(h.db, { title: "a" }, undefined, isoClock(T0));
      const b = createTicket(h.db, { title: "b" }, undefined, isoClock(T1));
      const c = createTicket(h.db, { title: "c" }, undefined, isoClock(T2));
      closeTicket(h.db, b.key, "done", undefined, undefined, isoClock(T3));
      // updated_at order now: b(T3), c(T2), a(T0)
      expect(listTickets(h.db).map((t) => t.key)).toEqual([b.key, c.key, a.key]);
      expect(
        listTickets(h.db, { statuses: ["open", "in_progress", "blocked"] }).map((t) => t.key),
      ).toEqual([c.key, a.key]);
      expect(listTickets(h.db, { statuses: ["done"] }).map((t) => t.key)).toEqual([b.key]);
    });

    it("applies limit and offset", () => {
      createTicket(h.db, { title: "a" }, undefined, isoClock(T0));
      createTicket(h.db, { title: "b" }, undefined, isoClock(T1));
      createTicket(h.db, { title: "c" }, undefined, isoClock(T2));
      expect(listTickets(h.db, { limit: 2 })).toHaveLength(2);
      expect(listTickets(h.db, { limit: 2, offset: 2 })).toHaveLength(1);
    });

    it("breaks updated_at ties by id desc (deterministic)", () => {
      createTicket(h.db, { title: "a" }, undefined, isoClock(T0));
      createTicket(h.db, { title: "b" }, undefined, isoClock(T0));
      expect(listTickets(h.db).map((t) => t.key)).toEqual(["PL-2", "PL-1"]);
    });

    it("counts tickets with and without a status filter", () => {
      const a = createTicket(h.db, { title: "a" }, undefined, isoClock(T0));
      createTicket(h.db, { title: "b" }, undefined, isoClock(T0));
      closeTicket(h.db, a.key, "done", undefined, undefined, isoClock(T1));
      expect(countTickets(h.db)).toBe(2);
      expect(countTickets(h.db, ["open"])).toBe(1);
      expect(countTickets(h.db, ["done", "wont_do"])).toBe(1);
      expect(countTickets(h.db, ["blocked"])).toBe(0);
    });

    it("lists events oldest first", () => {
      const t = createTicket(h.db, { title: "t" }, undefined, isoClock(T0));
      commentTicket(h.db, t.key, "one", undefined, isoClock(T1));
      commentTicket(h.db, t.key, "two", undefined, isoClock(T2));
      const events = listTicketEvents(h.db, t.id);
      expect(events.map((e) => e.kind)).toEqual(["created", "commented", "commented"]);
      expect(events.map((e) => e.detail).slice(1)).toEqual(["one", "two"]);
      const ids = events.map((e) => e.id);
      expect(ids).toEqual([...ids].sort((x, y) => x - y));
    });
  });
});
