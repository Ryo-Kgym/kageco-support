import assert from "node:assert/strict";
import test from "node:test";
import { applySavedDeal } from "../src/lib/freee-deal-results";
import { FreeeDealChangedError, getFreeeDeal, getFreeeDealMasters, searchFreeeDeals, updateFreeeDeal } from "../src/lib/freee-deals";

const companyId = 123;
const connection = { companyId, accessToken: "access-token" };
const apiDetail = {
  id: 17, account_item_id: 5, tax_code: 129, amount: 1100, vat: 100,
  tag_ids: [8, 9], description: "既存の備考", item_id: 14, section_id: 13, partner_id: 16,
};
const secondDetail = {
  id: 18, account_item_id: 8, tax_code: 136, amount: 550, vat: 50, tag_ids: [], description: null,
};
const exemptDetail = {
  id: 19, account_item_id: 7, tax_code: 2, amount: 50, vat: 0, tag_ids: [], description: null,
};
const apiDeal = {
  id: 5, company_id: companyId, issue_date: "2026-07-01", type: "expense", amount: 1700,
  partner_id: 2, due_date: "2026-07-31", ref_number: "T-10", receipt_ids: [35],
  payments: [{ id: 60 }], renews: [{ id: 61 }], details: [apiDetail, secondDetail, exemptDetail],
};

test("updates a visible deal in place and keeps the next search offset safe after a date or filter change", () => {
  const deal = { id: 5, issueDate: "2026-07-01", partnerId: 2, type: "expense" as const, amount: 1100, accountItemIds: [5] };
  const nextDeal = { ...deal, id: 6 };
  const page = { deals: [deal, nextDeal], nextOffset: 25, contentsByDeal: { 5: ["カード利用"] } };
  const filters = { startDate: "", endDate: "", partnerIds: [2], accountItemIds: [5] };
  const savedAmount = { ...deal, amount: 1400 };

  assert.deepEqual(applySavedDeal(page, filters, savedAmount), { ...page, deals: [savedAmount, nextDeal] });
  for (const saved of [{ ...deal, issueDate: "2026-07-03" }, { ...deal, partnerId: 3 }, { ...deal, accountItemIds: [8] }]) {
    assert.deepEqual(applySavedDeal(page, filters, saved), { ...page, deals: [saved, nextDeal], nextOffset: 24 });
  }
});

test("searches the selected company by issue date and matches any selected ID in each filter", async () => {
  const earlyRows = Array.from({ length: 100 }, (_, index) => ({
    ...apiDeal, id: index + 100, partner_id: 32,
  }));
  const subsequentRows = [
    { ...apiDeal, id: 6, partner_id: 3, details: [{ ...apiDetail, account_item_id: 99 }], payments: [{ date: "2026-12-01" }] },
    { ...apiDeal, id: 7, partner_id: 2, details: [apiDetail, { ...secondDetail, account_item_id: 5 }], payments: [{ date: "2026-08-10" }] },
    { ...apiDeal, id: 8, partner_id: 3, details: [apiDetail, secondDetail] },
    { ...apiDeal, id: 9, partner_id: null },
  ];
  const requests: string[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.pathname, "/api/1/deals");
    assert.equal(url.searchParams.get("company_id"), String(companyId));
    assert.equal(url.searchParams.get("start_issue_date"), "2026-07-01");
    assert.equal(url.searchParams.get("end_issue_date"), "2026-07-31");
    assert.equal(url.searchParams.get("partner_id"), null);
    assert.equal(url.searchParams.get("account_item_id"), null);
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer access-token");
    const offset = url.searchParams.get("offset") ?? "";
    requests.push(offset);
    return Response.json({ deals: offset === "0" ? earlyRows : subsequentRows, meta: { total_count: 104 } });
  };
  const page = await searchFreeeDeals({
    ...connection, offset: 0, fetcher,
    filters: { startDate: "2026-07-01", endDate: "2026-07-31", partnerIds: [2, 3], accountItemIds: [5, 8] },
  });
  assert.deepEqual(requests, ["0", "100"]);
  assert.deepEqual(page.deals.map(({ id, accountItemIds }) => [id, accountItemIds]), [[7, [5]], [8, [5, 8]]]);
  assert.equal(page.nextOffset, null);
  assert.deepEqual(page.journalDateRange, { startDate: "2026-07-01", endDate: "2026-08-10" });
});

test("passes single filters to freee, paginates deals, and includes unassigned deals when filters are clear", async () => {
  const rows = Array.from({ length: 100 }, (_, index) => ({
    ...apiDeal, id: index + 1, partner_id: index < 99 ? 2 : null,
  }));
  const requestQueries: URLSearchParams[] = [];
  const fetcher: typeof fetch = async (input) => {
    const query = new URL(String(input)).searchParams;
    requestQueries.push(query);
    const offset = Number(query.get("offset"));
    const matched = query.has("partner_id") ? rows.slice(0, -1) : rows;
    return Response.json({ deals: matched.slice(offset, offset + 100), meta: { total_count: matched.length } });
  };
  const single = await searchFreeeDeals({
    ...connection, offset: 0, fetcher,
    filters: { startDate: "", endDate: "", partnerIds: [2], accountItemIds: [8] },
  });
  assert.equal(single.deals.length, 25);
  assert.equal(single.nextOffset, 25);
  assert.equal(requestQueries[0].get("partner_id"), "2");
  assert.equal(requestQueries[0].get("account_item_id"), "8");

  const clear = await searchFreeeDeals({
    ...connection, offset: 75, fetcher,
    filters: { startDate: "", endDate: "", partnerIds: [], accountItemIds: [] },
  });
  assert.equal(requestQueries[1].has("partner_id"), false);
  assert.equal(requestQueries[1].has("account_item_id"), false);
  assert.equal(clear.deals.length, 25);
  assert.equal(clear.deals.at(-1)?.partnerId, null);
  assert.equal(clear.nextOffset, null);
});

test("filters for unassigned partners alone or alongside registered partners", async () => {
  const rows = [apiDeal, { ...apiDeal, id: 6, partner_id: 3 }, { ...apiDeal, id: 7, partner_id: null }];
  const fetcher: typeof fetch = async (input) => {
    const query = new URL(String(input)).searchParams;
    assert.equal(query.has("partner_id"), false);
    return Response.json({ deals: rows, meta: { total_count: rows.length } });
  };
  const filters = { startDate: "", endDate: "", accountItemIds: [] };
  const onlyUnassigned = await searchFreeeDeals({
    ...connection, offset: 0, fetcher, filters: { ...filters, partnerIds: [null] },
  });
  assert.deepEqual(onlyUnassigned.deals.map(({ id }) => id), [7]);

  const mixed = await searchFreeeDeals({
    ...connection, offset: 0, fetcher, filters: { ...filters, partnerIds: [2, null] },
  });
  assert.deepEqual(mixed.deals.map(({ id }) => id), [5, 7]);
});

test("loads masters with their official IDs and retains options from later pages", async () => {
  const needed = new Set(["/api/1/partners", "/api/1/account_items", "/api/1/taxes/companies/123", "/api/1/tags"]);
  const fetcher: typeof fetch = async (input) => {
    const url = new URL(String(input));
    needed.delete(url.pathname);
    switch (url.pathname) {
      case "/api/1/partners": {
        assert.equal(url.searchParams.get("company_id"), String(companyId));
        assert.equal(url.searchParams.get("limit"), "1000");
        if (url.searchParams.get("offset") === "0") {
          return Response.json({ partners: Array.from({ length: 1000 }, (_, index) => ({
            id: index + 1, name: `取引先 ${index + 1}`,
          })) });
        }
        assert.equal(url.searchParams.get("offset"), "1000");
        return Response.json({ partners: [{ id: 1001, name: "取引先 1001" }] });
      }
      case "/api/1/account_items":
        return Response.json({ account_items: [{ id: 5, name: "経費" }, { id: 6, name: "停止中", available: false }] });
      case "/api/1/taxes/companies/123":
        return Response.json({ taxes: [{ code: 0, name_ja: "税区分 0", available: true }, { code: 1, name_ja: "停止中", available: false }] });
      case "/api/1/tags":
        return Response.json({ tags: [{ id: 8, name: "メモタグ" }] });
      default:
        throw new Error(`Unexpected endpoint ${url.pathname}`);
    }
  };
  const masters = await getFreeeDealMasters({ ...connection, fetcher });
  assert.equal(needed.size, 0);
  assert.equal(masters.partners.length, 1001);
  assert.deepEqual(masters.partners.at(-1), { id: 1001, name: "取引先 1001" });
  assert.deepEqual(masters.accountItems, [{ id: 5, name: "経費" }]);
  assert.deepEqual(masters.taxes, [{ id: 0, name: "税区分 0" }]);
  assert.deepEqual(masters.tags, [{ id: 8, name: "メモタグ" }]);
});

test("updates the whole deal while retaining every detail ID and untouched writeable fields", async () => {
  const requests: string[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.pathname, "/api/1/deals/5");
    requests.push(init?.method ?? "");
    if (init?.method === "GET") {
      assert.equal(url.searchParams.get("company_id"), String(companyId));
      return Response.json({ deal: apiDeal });
    }
    assert.equal(init?.method, "PUT");
    assert.equal(new Headers(init?.headers).get("content-type"), "application/json");
    assert.deepEqual(JSON.parse(String(init?.body)), {
      company_id: companyId,
      type: "expense",
      issue_date: "2026-07-02",
      partner_id: 11,
      due_date: "2026-07-31",
      ref_number: "T-10",
      details: [
        { ...apiDetail, tag_ids: [21, 22], description: "更新した備考" },
        { id: 18, account_item_id: 9, tax_code: 2, amount: -120, tag_ids: [] },
        { id: 19, account_item_id: 7, tax_code: 2, amount: 50, tag_ids: [] },
      ],
    });
    return Response.json({ deal: {
      ...apiDeal, issue_date: "2026-07-02", partner_id: 11, amount: 1031,
      details: [apiDetail, { ...secondDetail, account_item_id: 9 }, exemptDetail],
    } });
  };
  const deal = await getFreeeDeal({ ...connection, id: 5, fetcher });
  const details = [
    { ...deal.details[0], tagIds: [21, 22], description: "更新した備考" },
    { ...deal.details[1], accountItemId: 9, taxCode: 2, amount: -120 },
    deal.details[2],
  ];
  const edit = { revision: deal.revision, issueDate: "2026-07-02", partnerId: 11, details };
  const saved = await updateFreeeDeal({ ...connection, id: 5, fetcher, edit });
  assert.deepEqual(requests, ["GET", "GET", "PUT"]);
  assert.deepEqual(saved, {
    id: 5, type: "expense", issueDate: "2026-07-02", partnerId: 11, amount: 1031, accountItemIds: [5, 9, 7],
  });
});

test("refuses a stale edit, a missing detail, and removal of an assigned partner", async () => {
  let current = apiDeal;
  const fetcher: typeof fetch = async (_input, init) => {
    assert.equal(init?.method, "GET");
    return Response.json({ deal: current });
  };
  const deal = await getFreeeDeal({ ...connection, id: 5, fetcher });
  await assert.rejects(updateFreeeDeal({ ...connection, id: 5, fetcher, edit: { ...deal, details: [deal.details[0]] } }), FreeeDealChangedError);
  await assert.rejects(updateFreeeDeal({ ...connection, id: 5, fetcher, edit: { ...deal, partnerId: null } }), /取引先を解除/);

  current = { ...current, ref_number: "変更済み" };
  await assert.rejects(updateFreeeDeal({ ...connection, id: 5, fetcher, edit: deal }), FreeeDealChangedError);
});

test("restricts invoice-origin edits to memo tags and skips unchanged submissions", async () => {
  let writes = 0;
  const current = { ...apiDeal, deal_origin_name: "freee請求書" };
  const fetcher: typeof fetch = async (_input, init) => {
    if (init?.method === "PUT") writes += 1;
    return Response.json({ deal: current });
  };
  const deal = await getFreeeDeal({ ...connection, id: 5, fetcher });
  assert.equal(deal.memoTagsOnly, true);
  const unchanged = await updateFreeeDeal({ ...connection, id: 5, fetcher, edit: deal });
  assert.deepEqual(unchanged, {
    id: 5, type: "expense", issueDate: "2026-07-01", partnerId: 2, amount: 1700, accountItemIds: [5, 8, 7],
  });
  await assert.rejects(updateFreeeDeal({ ...connection, id: 5, fetcher, edit: { ...deal, issueDate: "2026-07-03" } }), /メモタグのみ編集/);
  assert.equal(writes, 0);
  const details = [{ ...deal.details[0], tagIds: [11] }, ...deal.details.slice(1)];
  await updateFreeeDeal({ ...connection, id: 5, fetcher, edit: { ...deal, details } });
  assert.equal(writes, 1);
});

test("rejects an update response for a different deal or company", async () => {
  for (const invalid of [{ ...apiDeal, id: 6 }, { ...apiDeal, company_id: companyId + 1 }]) {
    const fetcher: typeof fetch = async (_input, init) => Response.json({ deal: init?.method === "PUT" ? invalid : apiDeal });
    const deal = await getFreeeDeal({ ...connection, id: 5, fetcher });
    const edit = { ...deal, issueDate: "2026-07-02" };
    await assert.rejects(updateFreeeDeal({ ...connection, id: 5, fetcher, edit }), /取引データを読み取れません/);
  }
});
