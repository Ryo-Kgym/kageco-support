import type { FreeeDealFilters, FreeeDealPage, FreeeDealSummary } from "./freee-deal-types";

export function applySavedDeal(page: FreeeDealPage, filters: FreeeDealFilters, saved: FreeeDealSummary): FreeeDealPage {
  const previous = page.deals.find((deal) => deal.id === saved.id);
  if (!previous) return page;

  const [partnerId] = filters.partnerIds;
  const [accountItemId] = filters.accountItemIds;
  const mayMoveInSearch = previous.issueDate !== saved.issueDate ||
    (filters.partnerIds.length === 1 && partnerId !== null && previous.partnerId !== saved.partnerId) ||
    (filters.accountItemIds.length === 1 && previous.accountItemIds.includes(accountItemId) !== saved.accountItemIds.includes(accountItemId));

  return {
    ...page,
    deals: page.deals.map((deal) => deal.id === saved.id ? saved : deal),
    // Revisit one position when the saved deal can move or leave the API results.
    nextOffset: mayMoveInSearch && page.nextOffset !== null ? Math.max(0, page.nextOffset - 1) : page.nextOffset,
  };
}
