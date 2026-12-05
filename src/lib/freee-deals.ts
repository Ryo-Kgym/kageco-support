import "server-only";

import { createHash } from "node:crypto";
import { accountingRequest, FreeeApiError } from "./freee";
import type {
  FreeeDeal,
  FreeeDealEdit,
  FreeeDealFilters,
  FreeeDealMaster,
  FreeeDealMasters,
  FreeeDealPage,
  FreeeDealSummary,
} from "./freee-deal-types";

type AccountingConnection = { accessToken: string; companyId: number; fetcher?: typeof fetch };

type ApiDetail = {
  id: number;
  account_item_id: number;
  tax_code: number;
  amount: number;
  tag_ids?: number[] | null;
  description?: string | null;
  item_id?: number | null;
  section_id?: number | null;
  partner_id?: number | null;
  segment_1_tag_id?: number | null;
  segment_2_tag_id?: number | null;
  segment_3_tag_id?: number | null;
  vat?: number | null;
};

type ApiDeal = {
  id: number;
  company_id: number;
  issue_date: string;
  type: FreeeDealSummary["type"];
  partner_id?: number | null;
  amount: number;
  details: ApiDetail[];
  payments?: { date?: string | null }[] | null;
  renews?: { update_date?: string | null }[] | null;
  due_date?: string | null;
  ref_number?: string | null;
  deal_origin_name?: string | null;
};

type ApiMaster = FreeeDealMaster & { available?: boolean };
type ApiTax = { code: number; name_ja: string; available?: boolean };

const resultPageSize = 25;
const apiDealPageSize = 100;
const apiDealPagesPerSearch = 5;
const masterPageSize = 1000;

export class FreeeDealChangedError extends Error {
  constructor(message = "freeeで取引が変更されました。取引を開き直してください。") {
    super(message);
    this.name = "FreeeDealChangedError";
  }
}

function companyQuery(companyId: number) {
  return new URLSearchParams({ company_id: String(companyId) });
}

function requireArray<T>(rows: T[] | undefined, message: string): T[] {
  if (!Array.isArray(rows)) throw new FreeeApiError(message);
  return rows;
}

function masterOptions(rows: ApiMaster[]): FreeeDealMaster[] {
  return rows.filter((row) => row.available !== false).map(({ id, name }) => ({ id, name }));
}

async function paginatedMaster(
  { accessToken, companyId, fetcher = fetch }: AccountingConnection,
  key: "partners" | "tags",
) {
  const records: ApiMaster[] = [];
  const query = companyQuery(companyId);
  query.set("limit", String(masterPageSize));
  for (let offset = 0; ; offset += masterPageSize) {
    query.set("offset", String(offset));
    const result = await accountingRequest<Partial<Record<typeof key, ApiMaster[]>>>(`${key}?${query}`, accessToken, fetcher);
    const page = requireArray(result?.[key], "freeeのマスタ一覧を読み取れませんでした。");
    records.push(...page);
    if (page.length < masterPageSize) return masterOptions(records);
  }
}

export async function getFreeeDealMasters(connection: AccountingConnection): Promise<FreeeDealMasters> {
  const { accessToken, companyId, fetcher = fetch } = connection;
  const [partners, accounts, taxCategories, tags] = await Promise.all([
    paginatedMaster(connection, "partners"),
    accountingRequest<{ account_items: ApiMaster[] }>(`account_items?${companyQuery(companyId)}`, accessToken, fetcher),
    accountingRequest<{ taxes: ApiTax[] }>(`taxes/companies/${companyId}`, accessToken, fetcher),
    paginatedMaster(connection, "tags"),
  ]);
  return {
    partners,
    accountItems: masterOptions(requireArray(accounts?.account_items, "freeeの勘定科目一覧を読み取れませんでした。")),
    taxes: requireArray(taxCategories?.taxes, "freeeの税区分一覧を読み取れませんでした。")
      .filter((tax) => tax.available !== false)
      .map(({ code, name_ja }) => ({ id: code, name: name_ja })),
    tags,
  };
}

function dealSummary(deal: ApiDeal, companyId: number): FreeeDealSummary {
  if (deal?.company_id !== companyId || !Number.isSafeInteger(deal.id) || !Number.isSafeInteger(deal.amount)
    || typeof deal.issue_date !== "string" || (deal.type !== "income" && deal.type !== "expense") || !Array.isArray(deal.details)
    || deal.details.some((detail) => !Number.isSafeInteger(detail?.account_item_id))) {
    throw new FreeeApiError("freeeの取引データを読み取れませんでした。");
  }
  return {
    id: deal.id,
    type: deal.type,
    issueDate: deal.issue_date,
    amount: deal.amount,
    partnerId: deal.partner_id ?? null,
    accountItemIds: [...new Set(deal.details.map((detail) => detail.account_item_id))],
  };
}

export async function searchFreeeDeals({
  accessToken, companyId, fetcher = fetch, filters, offset,
}: AccountingConnection & { filters: FreeeDealFilters; offset: number }): Promise<FreeeDealPage & {
  journalDateRange: { startDate: string; endDate: string } | null;
}> {
  const query = companyQuery(companyId);
  if (filters.startDate) query.set("start_issue_date", filters.startDate);
  if (filters.endDate) query.set("end_issue_date", filters.endDate);
  if (filters.partnerIds.length === 1 && filters.partnerIds[0] !== null) {
    query.set("partner_id", String(filters.partnerIds[0]));
  }
  if (filters.accountItemIds.length === 1) query.set("account_item_id", String(filters.accountItemIds[0]));
  query.set("limit", String(apiDealPageSize));

  const partnerIds = new Set(filters.partnerIds);
  const accountItemIds = new Set(filters.accountItemIds);
  const deals: FreeeDealSummary[] = [];
  const journalDates: string[] = [];
  function finish(nextOffset: number | null) {
    const dates = journalDates.sort();
    const startDate = dates[0];
    const endDate = dates.at(-1);
    return { deals, nextOffset, journalDateRange: startDate && endDate ? { startDate, endDate } : null };
  }

  let nextOffset = offset;
  for (let page = 0; page < apiDealPagesPerSearch; page += 1) {
    query.set("offset", String(nextOffset));
    const result = await accountingRequest<{ deals: ApiDeal[]; meta?: { total_count: number } }>(`deals?${query}`, accessToken, fetcher);
    const rows = requireArray(result?.deals, "freeeの取引一覧を読み取れませんでした。");
    const total = result.meta?.total_count;
    const allRowsRead = rows.length === 0 || (total === undefined ? rows.length < apiDealPageSize : nextOffset + rows.length >= total);
    for (const [index, row] of rows.entries()) {
      const deal = dealSummary(row, companyId);
      if (partnerIds.size && !partnerIds.has(deal.partnerId)) continue;
      if (accountItemIds.size && !deal.accountItemIds.some((id) => accountItemIds.has(id))) continue;
      deals.push(deal);
      journalDates.push(deal.issueDate);
      // A statement can be linked to a payment or renewal outside the deal date.
      const paymentDates = Array.isArray(row.payments) ? row.payments.map((payment) => payment?.date) : [];
      const renewalDates = Array.isArray(row.renews) ? row.renews.map((renewal) => renewal?.update_date) : [];
      for (const date of [...paymentDates, ...renewalDates]) {
        if (typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)) journalDates.push(date);
      }
      if (deals.length === resultPageSize) {
        const mayHaveMore = index + 1 < rows.length || !allRowsRead;
        return finish(mayHaveMore ? nextOffset + index + 1 : null);
      }
    }
    if (allRowsRead) return finish(null);
    nextOffset += rows.length;
  }
  return finish(nextOffset);
}

function revisionOf(deal: ApiDeal) {
  const stableJson = JSON.stringify(deal, (_key, value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]));
  });
  return createHash("sha256").update(stableJson).digest("base64url");
}

async function readDeal({ accessToken, companyId, id, fetcher = fetch }: AccountingConnection & { id: number }) {
  const result = await accountingRequest<{ deal: ApiDeal }>(`deals/${id}?${companyQuery(companyId)}`, accessToken, fetcher);
  const deal = result?.deal;
  const summary = dealSummary(deal, companyId);
  if (summary.id !== id || deal.details.length === 0 || deal.details.length > 100
    || deal.details.some((detail) => !Number.isSafeInteger(detail.id) || detail.id <= 0
      || !Number.isSafeInteger(detail.tax_code) || !Number.isSafeInteger(detail.amount)
      || (detail.tag_ids != null && !Array.isArray(detail.tag_ids)))) {
    throw new FreeeApiError("freeeの取引明細を読み取れませんでした。");
  }
  return { deal, summary };
}

export async function getFreeeDeal(connection: AccountingConnection & { id: number }): Promise<FreeeDeal> {
  const { deal, summary } = await readDeal(connection);
  return {
    id: summary.id,
    type: summary.type,
    issueDate: summary.issueDate,
    partnerId: summary.partnerId,
    revision: revisionOf(deal),
    memoTagsOnly: deal.deal_origin_name === "freee請求書" || undefined,
    details: deal.details.map((detail) => ({
      id: detail.id,
      accountItemId: detail.account_item_id,
      taxCode: detail.tax_code,
      amount: detail.amount,
      tagIds: detail.tag_ids ?? [],
      description: detail.description ?? "",
    })),
  };
}

export async function updateFreeeDeal({ edit, ...connection }:
  AccountingConnection & { id: number; edit: FreeeDealEdit },
): Promise<FreeeDealSummary> {
  const { deal, summary } = await readDeal(connection);
  const edits = new Map(edit.details.map((detail) => [detail.id, detail]));
  if (edit.revision !== revisionOf(deal) || edit.details.length !== deal.details.length || edits.size !== deal.details.length) {
    throw new FreeeDealChangedError();
  }
  if (edit.partnerId === null && summary.partnerId !== null) {
    throw new FreeeDealChangedError("設定済みの取引先を解除する場合はfreee会計で操作してください。");
  }

  let changed = edit.issueDate !== summary.issueDate || edit.partnerId !== summary.partnerId;
  let changedBeyondTags = changed;
  const details = deal.details.map((detail) => {
    const next = edits.get(detail.id);
    if (!next) throw new FreeeDealChangedError();
    const latestTags = detail.tag_ids ?? [];
    const tagsChanged = next.tagIds.length !== latestTags.length || next.tagIds.some((id) => !latestTags.includes(id));
    const taxOrAmountChanged = next.taxCode !== detail.tax_code || next.amount !== detail.amount;
    changedBeyondTags ||= taxOrAmountChanged || next.accountItemId !== detail.account_item_id
      || next.description !== (detail.description ?? "");
    changed ||= changedBeyondTags || tagsChanged;
    return {
      id: detail.id,
      account_item_id: next.accountItemId,
      tax_code: next.taxCode,
      amount: next.amount,
      tag_ids: tagsChanged ? next.tagIds : latestTags,
      description: next.description === (detail.description ?? "") ? detail.description ?? undefined : next.description,
      item_id: detail.item_id ?? undefined,
      section_id: detail.section_id ?? undefined,
      partner_id: detail.partner_id,
      segment_1_tag_id: detail.segment_1_tag_id ?? undefined,
      segment_2_tag_id: detail.segment_2_tag_id ?? undefined,
      segment_3_tag_id: detail.segment_3_tag_id ?? undefined,
      // freee requires omitting VAT for exempt rows, which can return a zero amount.
      vat: !taxOrAmountChanged && detail.vat ? detail.vat : undefined,
    };
  });
  if (!changed) return summary;
  if (changedBeyondTags && deal.deal_origin_name === "freee請求書") {
    throw new FreeeDealChangedError("freee請求書から登録された取引はメモタグのみ編集できます。");
  }

  const { accessToken, companyId, id, fetcher = fetch } = connection;
  const result = await accountingRequest<{ deal: ApiDeal }>(`deals/${id}`, accessToken, fetcher, {
    company_id: companyId,
    type: deal.type,
    issue_date: edit.issueDate,
    partner_id: edit.partnerId ?? undefined,
    due_date: deal.due_date ?? undefined,
    ref_number: deal.ref_number ?? undefined,
    details,
  }, "PUT");
  const saved = dealSummary(result?.deal, companyId);
  if (saved.id !== id) throw new FreeeApiError("freeeの取引データを読み取れませんでした。");
  return saved;
}
