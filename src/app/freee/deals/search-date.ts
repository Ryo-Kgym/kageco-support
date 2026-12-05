import { currentTokyoDate } from "@/lib/forecast-year";

export function defaultDealSearchStartDate() {
  const today = currentTokyoDate();
  const currentYear = Number(today.slice(0, 4));
  const startYear = today <= `${currentYear}-03-01` ? currentYear - 1 : currentYear;
  return `${startYear}-01-01`;
}
