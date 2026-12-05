import assert from "node:assert/strict";
import test from "node:test";
import { defaultDealSearchStartDate } from "../src/app/freee/deals/search-date";

test("defaults the deal search to the previous year through March 1 in Tokyo", (context) => {
  context.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-05T03:00:00Z") });
  assert.equal(defaultDealSearchStartDate(), "2026-01-01");

  context.mock.timers.setTime(Date.parse("2026-12-31T15:00:00Z"));
  assert.equal(defaultDealSearchStartDate(), "2026-01-01");

  context.mock.timers.setTime(Date.parse("2027-03-01T14:59:59Z"));
  assert.equal(defaultDealSearchStartDate(), "2026-01-01");

  context.mock.timers.setTime(Date.parse("2027-03-01T15:00:00Z"));
  assert.equal(defaultDealSearchStartDate(), "2027-01-01");
});
