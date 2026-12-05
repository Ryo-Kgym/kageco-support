"use server";

import { FreeeApiError, refreshFreeeTokens } from "@/lib/freee";
import { getFreeeDealContents } from "@/lib/freee-deal-journal-contents";
import type { FreeeDealEdit, FreeeDealFilters, FreeeDealPage, FreeeDealSummary } from "@/lib/freee-deal-types";
import { FreeeDealChangedError, getFreeeDeal, getFreeeDealMasters, searchFreeeDeals, updateFreeeDeal } from "@/lib/freee-deals";
import { freeeSettings } from "@/lib/freee-settings";
import { activeTokens } from "@/lib/forecast-store";
import { currentSession, getSessionTokens, saveSessionTokens } from "@/lib/security";

type DealContext = { companyId: number; accessToken: string };
type Result<T> = { ok: true; data: T } | { ok: false; error: string };

const reconnectMessage = "freeeに再ログインしてから、取引を開いてください。";
const searchError = "取引一覧を取得できませんでした。もう一度検索してください。";
const saveError = "保存結果を確認できませんでした。取引を開き直して、反映されているか確認してください。";
const pendingUpdates = new Set<string>();

class DealActionError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isIdList(value: unknown, allowUnassigned = false) {
  return Array.isArray(value) && Array.from(value).every((id) => isPositiveInteger(id) || (allowUnassigned && id === null)) &&
    new Set(value).size === value.length;
}

function isDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isDealFilters(value: unknown): value is FreeeDealFilters {
  if (!isRecord(value)) return false;
  const { startDate, endDate, partnerIds, accountItemIds } = value;
  return (startDate === "" || isDate(startDate)) && (endDate === "" || isDate(endDate)) &&
    (!startDate || !endDate || startDate <= endDate) && isIdList(partnerIds, true) && isIdList(accountItemIds);
}

function isDealEdit(value: unknown): value is FreeeDealEdit {
  if (!isRecord(value)) return false;
  const { revision, issueDate, partnerId, details } = value;
  if (typeof revision !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(revision) || !isDate(issueDate) ||
    (partnerId !== null && !isPositiveInteger(partnerId)) || !Array.isArray(details) || details.length < 1 || details.length > 100) return false;

  const lineIds = new Set<number>();
  for (const line of details) {
    if (!isRecord(line) || !isPositiveInteger(line.id) || lineIds.has(line.id) || !isPositiveInteger(line.accountItemId) ||
      typeof line.taxCode !== "number" || !Number.isInteger(line.taxCode) || line.taxCode < 0 || line.taxCode > 2_147_483_647 ||
      typeof line.amount !== "number" || !Number.isSafeInteger(line.amount) || !isIdList(line.tagIds) || typeof line.description !== "string") {
      return false;
    }
    lineIds.add(line.id);
  }
  return true;
}

function apiMessage(error: unknown, fallback: string, writing = false) {
  if (error instanceof DealActionError || error instanceof FreeeDealChangedError) return error.message;
  if (error instanceof FreeeApiError) {
    if (["expired_access_token", "invalid_grant", "re_authorization_required"].includes(error.code ?? "") || error.status === 401) {
      return reconnectMessage;
    }
    if (error.status === 403 || error.code === "user_do_not_have_permission") {
      return writing
        ? "freeeのアプリとログインユーザーに取引の更新権限があるか確認してください。アプリの権限を変更した場合は再ログインしてください。"
        : "freeeのアプリとログインユーザーに参照権限があるか確認してください。";
    }
    if (error.status === 404) return "対象の取引がfreeeで見つかりませんでした。一覧を検索し直してください。";
    if (error.status === 429) return "freee APIの利用上限に達しました。時間をおいて再実行してください。";
    if (writing && (error.status === 400 || error.status === 422)) {
      return "freeeが変更を受け付けませんでした。入力内容と、freee上で変更できる項目を確認してください。";
    }
  }
  return fallback;
}

async function dealContext(expectedCompanyId: number): Promise<DealContext> {
  const session = await currentSession();
  if (!session || session.companyId !== expectedCompanyId) throw new DealActionError(reconnectMessage);
  const cookieTokens = await getSessionTokens(session);
  if (!cookieTokens) throw new DealActionError(reconnectMessage);

  const tokens = await activeTokens(session, cookieTokens, ({ refreshToken }) => {
    const settings = freeeSettings();
    if (!settings) throw new DealActionError("freeeの接続設定を確認してください。");
    return refreshFreeeTokens({ ...settings, refreshToken });
  });
  if (!tokens) throw new DealActionError(reconnectMessage);
  if (tokens.expiresAt !== cookieTokens.expiresAt || tokens.accessToken !== cookieTokens.accessToken ||
    tokens.refreshToken !== cookieTokens.refreshToken || tokens.companyId !== cookieTokens.companyId) {
    await saveSessionTokens(session, tokens);
  }
  return { companyId: session.companyId, accessToken: tokens.accessToken };
}

async function runDealAction<T>(companyId: number, fallback: string, action: (context: DealContext) => Promise<T>, writing = false): Promise<Result<T>> {
  try {
    return { ok: true, data: await action(await dealContext(companyId)) };
  } catch (error) {
    return { ok: false, error: apiMessage(error, fallback, writing) };
  }
}

export async function loadDealMasters(companyId: number) {
  return runDealAction(companyId, "freeeから取引先・勘定科目などの選択肢を取得できませんでした。", getFreeeDealMasters);
}

export async function searchDeals(companyId: number, filters: FreeeDealFilters, offset = 0): Promise<Result<FreeeDealPage>> {
  if (!isDealFilters(filters) || !Number.isSafeInteger(offset) || offset < 0) {
    return { ok: false, error: "検索条件を確認してください。発生日の終了日は開始日以降にしてください。" };
  }
  return runDealAction(companyId, searchError, async (context) => {
    const { journalDateRange, ...page } = await searchFreeeDeals({ ...context, filters, offset });
    if (!journalDateRange) return page;
    const dealIds = page.deals.map(({ id }) => id);
    try {
      return { ...page, contentsByDeal: await getFreeeDealContents({ ...context, ...journalDateRange, dealIds }) };
    } catch {
      return { ...page, contentsByDeal: Object.fromEntries(dealIds.map((id) => [id, null])) };
    }
  });
}

export async function openDeal(companyId: number, id: number) {
  if (!isPositiveInteger(id)) return { ok: false as const, error: "取引IDを確認してください。" };
  return runDealAction(companyId, "取引を取得できませんでした。もう一度開いてください。", (context) => getFreeeDeal({ ...context, id }));
}

export async function saveDeal(companyId: number, id: number, edit: FreeeDealEdit): Promise<Result<FreeeDealSummary>> {
  if (!isPositiveInteger(id) || !isDealEdit(edit)) {
    return { ok: false, error: "入力内容を確認してください。金額は円単位の整数で入力してください。" };
  }

  return runDealAction(companyId, saveError, async (context) => {
    const key = `${context.companyId}:${id}`;
    if (pendingUpdates.has(key)) throw new DealActionError("この取引を保存中です。完了してから開き直してください。");
    pendingUpdates.add(key);
    try {
      return await updateFreeeDeal({ ...context, id, edit });
    } finally {
      pendingUpdates.delete(key);
    }
  }, true);
}
