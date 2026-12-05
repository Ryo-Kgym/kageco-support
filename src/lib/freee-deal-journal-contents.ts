import "server-only";

import { setTimeout as delay } from "node:timers/promises";
import { accountingCsv, accountingRequest, FreeeApiError } from "./freee";

type JournalReportResponse = {
  journals?: { id: number; company_id: number; status?: string };
};

const maxReportChecks = 12;
const reportTimeoutMs = 12_000;
const pollIntervalMs = 800;

function* csvRecords(csv: string): Generator<string[]> {
  let record: string[] = [];
  let field = "";
  let quoted = false;
  let quoteClosed = false;

  for (let index = csv.charCodeAt(0) === 0xfeff ? 1 : 0; index < csv.length; index += 1) {
    const character = csv[index];
    if (quoted) {
      if (character !== '"') {
        field += character;
      } else if (csv[index + 1] === '"') {
        field += '"';
        index += 1;
      } else {
        quoted = false;
        quoteClosed = true;
      }
    } else if (character === '"' && field === "" && !quoteClosed) {
      quoted = true;
    } else if (character === ",") {
      record.push(field);
      field = "";
      quoteClosed = false;
    } else if (character === "\r" || character === "\n") {
      if (character === "\r" && csv[index + 1] === "\n") index += 1;
      record.push(field);
      yield record;
      record = [];
      field = "";
      quoteClosed = false;
    } else {
      if (quoteClosed || character === '"') throw new FreeeApiError("freeeの仕訳帳CSVを読み取れませんでした。");
      field += character;
    }
  }

  if (quoted) throw new FreeeApiError("freeeの仕訳帳CSVを読み取れませんでした。");
  if (record.length > 0 || field !== "" || quoteClosed) yield [...record, field];
}

function contentsByDeal(csv: string, dealIds: readonly number[]): Record<string, string[]> {
  const records = csvRecords(csv);
  const firstRecord = records.next();
  if (firstRecord.done) throw new FreeeApiError("freeeの仕訳帳CSVを読み取れませんでした。");

  const headers = firstRecord.value.map((header) => header.trim());
  const idIndex = headers.indexOf("取引ID");
  const explicitContentsIndex = headers.indexOf("明細の取引内容");
  const contentsIndex = explicitContentsIndex >= 0 ? explicitContentsIndex : headers.indexOf("摘要");
  if (idIndex < 0 || contentsIndex < 0) throw new FreeeApiError("freeeの仕訳帳CSVに取引IDまたは摘要がありません。");

  const requested = new Set(dealIds.map(String));
  const contents = new Map<string, Set<string>>();
  for (const record of records) {
    if (record.length === 1 && record[0] === "") continue;
    if (record.length !== headers.length) throw new FreeeApiError("freeeの仕訳帳CSVを読み取れませんでした。");
    const dealId = record[idIndex]?.trim();
    const description = record[contentsIndex]?.trim();
    if (!requested.has(dealId) || !description) continue;

    const descriptions = contents.get(dealId) ?? new Set<string>();
    descriptions.add(description);
    contents.set(dealId, descriptions);
  }
  return Object.fromEntries(Array.from(contents, ([id, descriptions]) => [id, [...descriptions]]));
}

export async function getFreeeDealContents({
  accessToken, companyId, startDate, endDate, dealIds, fetcher = fetch,
  waitForPoll = (signal) => delay(pollIntervalMs, undefined, { signal }),
}: {
  accessToken: string;
  companyId: number;
  startDate: string;
  endDate: string;
  dealIds: readonly number[];
  fetcher?: typeof fetch;
  waitForPoll?: (signal: AbortSignal) => Promise<void>;
}): Promise<Record<string, string[]>> {
  if (dealIds.length === 0) return {};

  const companyQuery = new URLSearchParams({ company_id: String(companyId) });
  const exportQuery = new URLSearchParams(companyQuery);
  exportQuery.set("download_type", "generic");
  exportQuery.set("encoding", "utf-8");
  exportQuery.set("start_date", startDate);
  exportQuery.set("end_date", endDate);
  // Select only the linked statement description for the legacy CSV's 摘要 column.
  exportQuery.set("visible_tags[]", "wallet_txn_description");
  exportQuery.set("visible_ids[]", "deal_id");

  const deadline = AbortSignal.timeout(reportTimeoutMs);
  const boundedFetch: typeof fetch = (input, init) => fetcher(input, {
    ...init, signal: init?.signal ? AbortSignal.any([deadline, init.signal]) : deadline,
  });
  const started = await accountingRequest<JournalReportResponse>(`journals?${exportQuery}`, accessToken, boundedFetch);
  const report = started?.journals;
  if (report?.company_id !== companyId || !Number.isSafeInteger(report.id) || report.id <= 0) {
    throw new FreeeApiError("freeeの仕訳帳の受付情報を読み取れませんでした。");
  }

  const reportPath = `journals/reports/${report.id}`;
  for (let check = 0; check < maxReportChecks; check += 1) {
    if (check > 0) await waitForPoll(deadline);

    const checked = await accountingRequest<JournalReportResponse>(`${reportPath}/status?${companyQuery}`, accessToken, boundedFetch);
    const status = checked?.journals;
    if (status?.company_id !== companyId || status.id !== report.id) {
      throw new FreeeApiError("freeeの仕訳帳の状態を読み取れませんでした。");
    }
    if (status.status === "uploaded") {
      const csv = await accountingCsv(`${reportPath}/download?${companyQuery}`, accessToken, boundedFetch);
      return contentsByDeal(csv, dealIds);
    }
    if (status.status !== "enqueued" && status.status !== "working") {
      throw new FreeeApiError("freeeの仕訳帳を出力できませんでした。");
    }
  }
  throw new FreeeApiError("freeeの仕訳帳の出力がタイムアウトしました。");
}
