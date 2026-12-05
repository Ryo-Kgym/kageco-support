"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { loadDealMasters, openDeal, saveDeal, searchDeals } from "@/app/freee/deals/actions";
import { applySavedDeal } from "@/lib/freee-deal-results";
import type {
  FreeeDeal, FreeeDealDetail, FreeeDealEdit, FreeeDealFilters, FreeeDealMaster,
  FreeeDealMasters, FreeeDealPage,
} from "@/lib/freee-deal-types";
import styles from "./freee-deal-editor.module.css";

const yen = new Intl.NumberFormat("ja-JP");

function masterName(options: FreeeDealMaster[], id: number) {
  return options.find((option) => option.id === id)?.name ?? `ID ${id}`;
}

function includeExisting(options: FreeeDealMaster[], ids: number[]) {
  const missing = ids.filter((id) => !options.some((option) => option.id === id));
  return [...options, ...missing.map((id) => ({ id, name: `現在の値（ID ${id}）` }))];
}

type Choice<Id extends number | null> = { id: Id; name: string };

function choicesMatchingKeyword<T extends { name: string }>(options: T[], keyword: string): T[] {
  const terms = keyword.normalize("NFKC").toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return options;
  return options.filter(({ name }) => {
    const normalizedName = name.normalize("NFKC").toLowerCase();
    return terms.every((term) => normalizedName.includes(term));
  });
}

function ChoiceKeywordInput({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <input type="search" aria-label={`${label}のキーワード`} placeholder="名前で絞り込む" value={value}
      onChange={(event) => onChange(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing) event.preventDefault();
      }} />
  );
}

function MasterChoices<Id extends number | null>({ options, selected, onChange }: {
  options: Choice<Id>[];
  selected: Id[];
  onChange: (ids: Id[]) => void;
}) {
  if (options.length === 0) return <p className="form-hint">選択できる項目がありません。</p>;
  const checkedIds = new Set(selected);
  return (
    <div className={styles.choices}>
      {options.map(({ id, name }) => (
        <label key={id ?? "unassigned"} className="check-field">
          <input type="checkbox" checked={checkedIds.has(id)} onChange={(event) => onChange(
            event.currentTarget.checked ? [...selected, id] : selected.filter((value) => value !== id),
          )} />
          {name}
        </label>
      ))}
    </div>
  );
}

function FilterChoices<Id extends number | null>({ label, options, selected, onChange }: {
  label: string;
  options: Choice<Id>[];
  selected: Id[];
  onChange: (ids: Id[]) => void;
}) {
  const [keyword, setKeyword] = useState("");
  const hasKeyword = keyword.trim() !== "";
  const visibleOptions = choicesMatchingKeyword(options, keyword);
  const checkedIds = new Set(selected);
  const selectLabel = hasKeyword ? "表示中を全選択" : "全選択";

  return (
    <fieldset className="form-group">
      <legend>{label}</legend>
      <div className="form-field">
        <ChoiceKeywordInput label={label} value={keyword} onChange={setKeyword} />
      </div>
      <div className={styles.choiceActions}>
        <button type="button" className="dashboard-button secondary" aria-label={`${label}の${selectLabel}`}
          disabled={visibleOptions.every(({ id }) => checkedIds.has(id))}
          onClick={() => onChange([...new Set([...selected, ...visibleOptions.map(({ id }) => id)])])}>{selectLabel}</button>
        <button type="button" className="dashboard-button secondary" aria-label={`${label}を全解除`}
          disabled={selected.length === 0} onClick={() => onChange([])}>全解除</button>
        <span className="form-hint">{selected.length}件選択</span>
      </div>
      {hasKeyword && visibleOptions.length === 0
        ? <p className="form-hint" role="status">キーワードに一致する候補がありません。</p>
        : <MasterChoices options={visibleOptions} selected={selected} onChange={onChange} />}
    </fieldset>
  );
}

function MasterSelect({ label, name, options, selected, allowEmpty = false, disabled = false, searchable = false }: {
  label: string;
  name: string;
  options: FreeeDealMaster[];
  selected: number | null;
  allowEmpty?: boolean;
  disabled?: boolean;
  searchable?: boolean;
}) {
  const selectId = useId();
  const [value, setValue] = useState(selected === null ? "" : String(selected));
  const [keyword, setKeyword] = useState("");
  const allOptions = includeExisting(options, selected === null ? [] : [selected]);
  const matches = choicesMatchingKeyword(allOptions, keyword);
  const currentOption = allOptions.find(({ id }) => String(id) === value);
  const keepCurrent = currentOption && !matches.includes(currentOption);

  return (
    <div className="form-field">
      <label htmlFor={selectId}>{label}</label>
      {searchable && !disabled && <ChoiceKeywordInput label={label} value={keyword} onChange={setKeyword} />}
      <select id={selectId} name={name} value={value} required={!allowEmpty} disabled={disabled}
        onChange={(event) => setValue(event.currentTarget.value)}>
        {allowEmpty && <option value="">未設定</option>}
        {keepCurrent && <option value={currentOption.id}>{currentOption.name}</option>}
        {matches.map(({ id, name }) => (
          <option key={id} value={id}>{name}</option>
        ))}
      </select>
      {keyword.trim() !== "" && matches.length === 0 && <p className="form-hint" role="status">キーワードに一致する候補がありません。</p>}
    </div>
  );
}

function DetailFields({ detail, masters, index, memoTagsOnly }: {
  detail: FreeeDealDetail;
  masters: FreeeDealMasters;
  index: number;
  memoTagsOnly?: boolean;
}) {
  const [tagsOpen, setTagsOpen] = useState(false);
  const [tagIds, setTagIds] = useState(detail.tagIds);
  const prefix = `detail-${detail.id}`;
  return (
    <fieldset className={`form-group ${styles.detail}`}>
      <legend>明細行 {index + 1}</legend>
      <div className="field-grid">
        <MasterSelect label="勘定科目" name={`${prefix}-account`} options={masters.accountItems} selected={detail.accountItemId}
          disabled={memoTagsOnly} searchable />
        <MasterSelect label="税区分" name={`${prefix}-tax`} options={masters.taxes} selected={detail.taxCode} disabled={memoTagsOnly} />
        <label className="form-field">
          <span>金額（税込・円）</span>
          <input name={`${prefix}-amount`} type="number" defaultValue={detail.amount}
            min={Number.MIN_SAFE_INTEGER} max={Number.MAX_SAFE_INTEGER} step="1" required disabled={memoTagsOnly} />
        </label>
        <label className="form-field">
          <span>備考</span>
          <textarea className={styles.description} name={`${prefix}-description`} rows={2} defaultValue={detail.description}
            disabled={memoTagsOnly} />
        </label>
      </div>
      <details className={styles.tags} onToggle={(event) => setTagsOpen(event.currentTarget.open)}>
        <summary>メモタグ（{tagIds.length}件選択）</summary>
        {tagIds.length > 0 && <p className="form-hint">{tagIds.map((id) => masterName(masters.tags, id)).join("、")}</p>}
        {tagsOpen && <MasterChoices options={includeExisting(masters.tags, detail.tagIds)} selected={tagIds} onChange={setTagIds} />}
      </details>
      {tagIds.map((id) => <input key={id} type="hidden" name={`${prefix}-tag`} value={id} />)}
    </fieldset>
  );
}

function DealDialog({ deal, masters, saving, error, onCancel, onSave }: {
  deal: FreeeDeal;
  masters: FreeeDealMasters;
  saving: boolean;
  error: string | null;
  onCancel: () => void;
  onSave: (edit: FreeeDealEdit) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const form = new FormData(event.currentTarget);
    const partner = form.get("partner");
    onSave({
      revision: deal.revision,
      issueDate: deal.memoTagsOnly ? deal.issueDate : String(form.get("issueDate")),
      partnerId: deal.memoTagsOnly ? deal.partnerId : partner ? Number(partner) : null,
      details: deal.details.map((detail) => {
        const prefix = `detail-${detail.id}`;
        const tagIds = form.getAll(`${prefix}-tag`).map(Number);
        if (deal.memoTagsOnly) return { ...detail, tagIds };
        return {
          id: detail.id,
          accountItemId: Number(form.get(`${prefix}-account`)),
          taxCode: Number(form.get(`${prefix}-tax`)),
          amount: Number(form.get(`${prefix}-amount`)),
          tagIds,
          description: String(form.get(`${prefix}-description`) ?? ""),
        };
      }),
    });
  }

  return (
    <dialog ref={dialog} className={styles.dialog} aria-labelledby="freee-deal-dialog-heading"
      onCancel={(event) => {
        event.preventDefault();
        if (!saving) onCancel();
      }}>
      <header className="panel-heading">
        <h2 id="freee-deal-dialog-heading">取引を編集</h2>
        <p>取引ID {deal.id} · {deal.type === "income" ? "収入" : "支出"}</p>
        {deal.memoTagsOnly ? <p>freee請求書から登録された取引です。この画面ではメモタグを編集できます。</p> : (
          <>
            <p>発生日と取引先は取引全体の項目です。</p>
            <p>金額は税込の円で入力してください。freeeは保存時に内税方式で消費税を計算します。</p>
          </>
        )}
      </header>
      <form onSubmit={submit} className={styles.form}>
        <fieldset className="form-group" disabled={saving}>
          <div className="field-grid">
            <label className="form-field">
              <span>発生日</span>
              <input name="issueDate" type="date" defaultValue={deal.issueDate} required disabled={deal.memoTagsOnly} />
            </label>
            <MasterSelect label="取引先" name="partner" options={masters.partners} selected={deal.partnerId}
              allowEmpty={deal.partnerId === null}
              disabled={deal.memoTagsOnly} />
          </div>
          {deal.details.map((detail, index) => <DetailFields key={detail.id} detail={detail} masters={masters} index={index}
            memoTagsOnly={deal.memoTagsOnly} />)}
        </fieldset>
        {error && <p className={`dashboard-notice ${styles.error}`} role="alert">{error}</p>}
        <div className={`form-footer ${styles.editActions}`}>
          <button type="button" className="dashboard-button secondary" disabled={saving} onClick={onCancel}>キャンセル</button>
          <button type="submit" className="dashboard-button" disabled={saving}>{saving ? "保存中…" : "freeeに保存"}</button>
        </div>
      </form>
    </dialog>
  );
}

type Results = { filters: FreeeDealFilters; page: FreeeDealPage };
type RequestKind = "search" | "more" | "open" | "save";
type MasterState = { status: "loading" } | { status: "failed"; error: string } | { status: "ready"; data: FreeeDealMasters };

export function FreeeDealEditor({ companyId, defaultFilters }: { companyId: number; defaultFilters: FreeeDealFilters }) {
  const [masterState, setMasterState] = useState<MasterState>({ status: "loading" });
  const [masterAttempt, setMasterAttempt] = useState(0);
  const [filters, setFilters] = useState(defaultFilters);
  const [results, setResults] = useState<Results | null>(null);
  const [editing, setEditing] = useState<FreeeDeal | null>(null);
  const [request, setRequest] = useState<RequestKind | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const busy = request !== null;

  useEffect(() => {
    let active = true;
    void loadDealMasters(companyId).then((result) => {
      if (active) setMasterState(result.ok ? { status: "ready", data: result.data } : { status: "failed", error: result.error });
    }).catch(() => {
      if (active) setMasterState({ status: "failed", error: "freeeのマスタ情報を取得できませんでした。" });
    });
    return () => { active = false; };
  }, [companyId, masterAttempt]);

  async function loadResults(submitted: FreeeDealFilters, offset?: number) {
    if (busy) return;
    const previousPage = offset === undefined ? undefined : results?.page;
    const previous = previousPage?.deals ?? [];
    setRequest(offset === undefined ? "search" : "more");
    setListError(null);
    setSaved(false);
    try {
      const result = await searchDeals(companyId, submitted, offset);
      if (!result.ok) {
        setListError(result.error);
        return;
      }
      const seen = new Set(previous.map(({ id }) => id));
      const page = {
        ...result.data,
        deals: [...previous, ...result.data.deals.filter(({ id }) => !seen.has(id))],
        contentsByDeal: { ...previousPage?.contentsByDeal, ...result.data.contentsByDeal },
      };
      setResults({ filters: submitted, page });
    } catch {
      setListError("freeeの取引一覧を取得できませんでした。もう一度お試しください。");
    } finally {
      setRequest(null);
    }
  }

  async function selectDeal(id: number, button: HTMLButtonElement) {
    if (busy) return;
    setRequest("open");
    setListError(null);
    setEditError(null);
    setSaved(false);
    try {
      const result = await openDeal(companyId, id);
      if (result.ok) {
        editButton.current = button;
        setEditing(result.data);
      } else {
        setListError(result.error);
      }
    } catch {
      setListError("freeeの取引を取得できませんでした。もう一度お試しください。");
    } finally {
      setRequest(null);
    }
  }

  function closeEditor() {
    setEditing(null);
    const button = editButton.current;
    requestAnimationFrame(() => button?.focus({ preventScroll: true }));
  }

  async function updateDeal(edit: FreeeDealEdit) {
    if (busy || !editing) return;
    setRequest("save");
    setEditError(null);
    try {
      const result = await saveDeal(companyId, editing.id, edit);
      if (!result.ok) {
        setEditError(result.error);
        return;
      }
      setResults((current) => current && {
        ...current,
        page: applySavedDeal(current.page, current.filters, result.data),
      });
      closeEditor();
      setSaved(true);
    } catch {
      setEditError("保存結果を確認できませんでした。取引を開き直して内容を確認してください。");
    } finally {
      setRequest(null);
    }
  }

  if (masterState.status === "loading") return <p className="dashboard-notice" role="status">freeeのマスタ情報を取得中です。</p>;
  if (masterState.status === "failed") {
    return (
      <section className={`dashboard-panel ${styles.form}`} aria-label="freeeのマスタ情報">
        <p className={`dashboard-notice ${styles.error}`} role="alert">{masterState.error}</p>
        <div>
          <button type="button" className="dashboard-button secondary" onClick={() => {
            setMasterState({ status: "loading" });
            setMasterAttempt((value) => value + 1);
          }}>マスタ情報を再取得</button>
        </div>
      </section>
    );
  }

  const masters = masterState.data;
  const page = results?.page ?? null;
  const contentsByDeal = page?.contentsByDeal ?? {};
  const nextOffset = page?.nextOffset ?? null;
  const searching = request === "search" || request === "more";
  return (
    <div className={styles.editor}>
      <section className="dashboard-panel" aria-labelledby="freee-deal-search-heading">
        <header className="panel-heading">
          <h2 id="freee-deal-search-heading">取引を検索</h2>
          <p>取引先と勘定科目はそれぞれ複数選択できます。未選択の場合はすべてを対象にします。</p>
        </header>
        <form className={styles.form} onSubmit={(event) => {
          event.preventDefault();
          void loadResults(filters);
        }}>
          <fieldset className="form-group" disabled={busy}>
            <legend>発生日</legend>
            <div className="field-grid">
              <label className="form-field">
                <span>開始日</span>
                <input type="date" value={filters.startDate}
                  onChange={(event) => setFilters({ ...filters, startDate: event.currentTarget.value })} />
              </label>
              <label className="form-field">
                <span>終了日</span>
                <input type="date" min={filters.startDate || undefined} value={filters.endDate}
                  onChange={(event) => setFilters({ ...filters, endDate: event.currentTarget.value })} />
              </label>
            </div>
            <div className="field-grid">
              <FilterChoices label="取引先" options={[{ id: null, name: "未設定" }, ...masters.partners]} selected={filters.partnerIds}
                onChange={(partnerIds) => setFilters({ ...filters, partnerIds })} />
              <FilterChoices label="勘定科目" options={masters.accountItems} selected={filters.accountItemIds}
                onChange={(accountItemIds) => setFilters({ ...filters, accountItemIds })} />
            </div>
          </fieldset>
          <div className="form-footer">
            <button type="submit" className="dashboard-button" disabled={busy}>{request === "search" ? "検索中…" : "検索"}</button>
          </div>
        </form>
      </section>

      <section className="dashboard-panel" aria-labelledby="freee-deal-results-heading">
        <header className="panel-heading">
          <h2 id="freee-deal-results-heading">検索結果</h2>
        </header>
        <div className={styles.resultStatus}>
          {listError && <p className={`dashboard-notice ${styles.error}`} role="alert">{listError}</p>}
          {(page || searching) && (
            <p className="form-hint" role="status">
              {page && `${page.deals.length}件表示`}
              {request === "open" && " · 取引の詳細を取得中です。"}
              {searching && `${page ? " · " : ""}取引を検索中です。`}
              {saved && " · freeeの取引を更新しました。"}
            </p>
          )}
          {results === null && request === null && !listError && <p className="form-hint">検索条件を指定して検索してください。</p>}
        </div>
        {page && page.deals.length > 0 && (
          <div className="table-scroll" tabIndex={0} role="region" aria-label="freeeの取引一覧">
            <table className={`month-table ${styles.resultTable}`}>
              <thead>
                <tr>
                  <th scope="col">発生日</th>
                  <th scope="col">収支</th>
                  <th scope="col">取引先</th>
                  <th scope="col">勘定科目</th>
                  <th scope="col">取引内容</th>
                  <th scope="col" className="numeric-cell">金額（税込）</th>
                  <th scope="col">操作</th>
                </tr>
              </thead>
              <tbody>
                {page.deals.map((deal) => (
                  <tr key={deal.id} data-deal-type={deal.type}>
                    <th scope="row">{deal.issueDate}</th>
                    <td>{deal.type === "income" ? "収入" : "支出"}</td>
                    <td>{deal.partnerId === null ? "未設定" : masterName(masters.partners, deal.partnerId)}</td>
                    <td>{deal.accountItemIds.map((id) => masterName(masters.accountItems, id)).join("、")}</td>
                    <td className={styles.dealContents}>
                      {contentsByDeal[deal.id] === null ? "取得できません" : contentsByDeal[deal.id]?.join("\n") || "—"}
                    </td>
                    <td className="numeric-cell">{yen.format(deal.amount)}円</td>
                    <td><button type="button" className="dashboard-button secondary" disabled={busy}
                      aria-label={`${deal.issueDate}の取引 ${deal.id}を編集`}
                      onClick={(event) => void selectDeal(deal.id, event.currentTarget)}>編集</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {page?.deals.length === 0 && nextOffset === null && <p className="form-hint">条件に一致する取引はありません。</p>}
        {results && nextOffset !== null && (
          <div className={`form-footer ${styles.resultActions}`}>
            <button type="button" className="dashboard-button secondary" disabled={busy}
              onClick={() => void loadResults(results.filters, nextOffset)}>
              {results.page.deals.length === 0 ? "続きから検索" : "さらに表示"}
            </button>
          </div>
        )}
      </section>
      {editing && <DealDialog deal={editing} masters={masters} saving={request === "save"} error={editError}
        onCancel={closeEditor} onSave={(edit) => void updateDeal(edit)} />}
    </div>
  );
}
