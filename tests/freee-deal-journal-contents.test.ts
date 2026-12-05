import assert from "node:assert/strict";
import test from "node:test";
import { getFreeeDealContents } from "../src/lib/freee-deal-journal-contents";

const request = {
  accessToken: "access-token", companyId: 123, startDate: "2026-02-01", endDate: "2026-02-28", dealIds: [31, 32, 33],
};
const report = { id: 77, company_id: request.companyId };
const noWait = async () => {};

test("exports only the wallet statement description and joins CSV values by requested deal ID", async () => {
  const paths: string[] = [];
  const statuses = ["enqueued", "working", "uploaded"];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, "https://api.freee.co.jp");
    assert.equal(url.searchParams.get("company_id"), String(request.companyId));
    assert.equal(init?.method, "GET");
    assert.equal(init?.cache, "no-store");
    assert.equal(init?.redirect, "error");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer access-token");
    paths.push(url.pathname);

    if (url.pathname === "/api/1/journals") {
      assert.equal(url.searchParams.get("download_type"), "generic");
      assert.equal(url.searchParams.get("encoding"), "utf-8");
      assert.deepEqual(url.searchParams.getAll("visible_tags[]"), ["wallet_txn_description"]);
      assert.deepEqual(url.searchParams.getAll("visible_ids[]"), ["deal_id"]);
      assert.equal(url.searchParams.get("start_date"), request.startDate);
      assert.equal(url.searchParams.get("end_date"), request.endDate);
      return Response.json({ journals: { ...report, status_url: "https://example.invalid/status" } }, { status: 202 });
    }
    if (url.pathname === "/api/1/journals/reports/77/status") {
      return Response.json({ journals: { ...report, status: statuses.shift(), download_url: "https://example.invalid/download" } });
    }
    assert.equal(url.pathname, "/api/1/journals/reports/77/download");
    assert.equal(new Headers(init?.headers).get("accept"), "text/csv");
    return new Response('\ufeff"摘要","取引ID","その他"\r\n' +
      '"取引先, ""支払""\r\n２行目",31,\r\n"取引先, ""支払""\r\n２行目",31,\r\n' +
      '" 別明細 ",31,\r\n対象外,99,\r\n,32,\r\n別取引,33,', { headers: { "Content-Type": "text/csv" } });
  };

  assert.deepEqual(await getFreeeDealContents({ ...request, fetcher, waitForPoll: noWait }), {
    "31": ['取引先, "支払"\r\n２行目', "別明細"], "33": ["別取引"],
  });
  assert.deepEqual(paths, [
    "/api/1/journals", "/api/1/journals/reports/77/status", "/api/1/journals/reports/77/status",
    "/api/1/journals/reports/77/status", "/api/1/journals/reports/77/download",
  ]);
});

test("keeps polling bounded and short-circuits empty deal IDs", async () => {
  let calls = 0;
  const fetcher: typeof fetch = async () => {
    calls += 1;
    return Response.json({ journals: { ...report, status: "working" } });
  };
  assert.deepEqual(await getFreeeDealContents({ ...request, dealIds: [], fetcher }), {});
  assert.equal(calls, 0);
  await assert.rejects(getFreeeDealContents({ ...request, fetcher, waitForPoll: noWait }), /タイムアウト/);
  assert.equal(calls, 13);
});

test("rejects a returned report from another company and CSV without an unambiguous deal-ID column", async () => {
  const wrongCompany: typeof fetch = async () => Response.json({ journals: { ...report, company_id: 456 } });
  await assert.rejects(getFreeeDealContents({ ...request, fetcher: wrongCompany }), /受付情報/);

  const missingHeader: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/download")) return new Response("摘要,金額\n出金,1000\n");
    return Response.json({ journals: { ...report, status: "uploaded" } });
  };
  await assert.rejects(getFreeeDealContents({ ...request, fetcher: missingHeader }), /取引ID/);
});
