export type FreeeDealFilters = {
  startDate: string;
  endDate: string;
  partnerIds: (number | null)[];
  accountItemIds: number[];
};

export type FreeeDealMaster = { id: number; name: string };

export type FreeeDealMasters = {
  partners: FreeeDealMaster[];
  accountItems: FreeeDealMaster[];
  taxes: FreeeDealMaster[];
  tags: FreeeDealMaster[];
};

type FreeeDealType = "income" | "expense";

export type FreeeDealSummary = {
  id: number;
  issueDate: string;
  partnerId: number | null;
  type: FreeeDealType;
  amount: number;
  accountItemIds: number[];
};

export type FreeeDealPage = {
  deals: FreeeDealSummary[];
  nextOffset: number | null;
  contentsByDeal?: Record<string, string[] | null>;
};

export type FreeeDealDetail = {
  id: number;
  accountItemId: number;
  taxCode: number;
  amount: number;
  tagIds: number[];
  description: string;
};

export type FreeeDealEdit = {
  revision: string;
  issueDate: string;
  partnerId: number | null;
  details: FreeeDealDetail[];
};

export type FreeeDeal = FreeeDealEdit & { id: number; type: FreeeDealType; memoTagsOnly?: boolean };
