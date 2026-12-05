import Link from "next/link";
import { FreeeDealEditor } from "@/components/freee-deal-editor";
import { APP_NAME } from "@/lib/app-name";
import { forecastLocation, selectedForecastYear } from "@/lib/forecast-year";
import { requireSession } from "@/lib/security";
import { defaultDealSearchStartDate } from "./search-date";

export const metadata = { title: `freee取引 | ${APP_NAME}` };
export const maxDuration = 120;

export default async function FreeeDealsPage({ searchParams }: { searchParams: Promise<{ year?: string | string[] }> }) {
  const session = await requireSession();
  const { year } = await searchParams;
  const home = forecastLocation(selectedForecastYear(year));

  return (
    <div className="dashboard-shell">
      <header className="dashboard-topbar">
        <div className="topbar-content">
          <Link href={home} className="dashboard-brand"><span className="brand-mark" aria-hidden="true">年</span>{APP_NAME}</Link>
          <nav className="dashboard-nav" aria-label="メインナビゲーション">
            <Link href={home}>ダッシュボード</Link>
          </nav>
        </div>
      </header>
      <main className="dashboard-main">
        <header className="dashboard-header">
          <div>
            <p className="dashboard-period">{session.companyName}</p>
            <h1 className="dashboard-title">freee取引</h1>
          </div>
        </header>
        <FreeeDealEditor
          key={session.companyId}
          companyId={session.companyId}
          defaultFilters={{ startDate: defaultDealSearchStartDate(), endDate: "", partnerIds: [], accountItemIds: [] }}
        />
      </main>
    </div>
  );
}
