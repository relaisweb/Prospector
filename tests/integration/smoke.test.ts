import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setup, type TestCtx } from "../helpers/env.js";

let t: TestCtx;
beforeAll(async () => {
  t = await setup();
});
afterAll(async () => t.dispose());

describe("smoke", () => {
  it("GET /me en mode développement", async () => {
    const r = await t.call("GET", "/me");
    expect(r.status).toBe(200);
    expect(r.json.data.devMode).toBe(true);
  });
  it("offres initiales", async () => {
    const r = await t.call("GET", "/offers");
    expect(r.json.data.map((o: any) => o.one_time_cents).sort()).toEqual([150000, 250000, 350000]);
  });
});
