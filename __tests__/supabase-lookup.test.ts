import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { findOrderByCode, upsertOrderLocation } from "../lib/supabase";

describe("Supabase lookup helpers", () => {
  it("exposes lookup and upsert helpers", () => {
    assert.equal(typeof findOrderByCode, "function");
    assert.equal(typeof upsertOrderLocation, "function");
  });
});
