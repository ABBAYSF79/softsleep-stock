import { format, parseISO } from "date-fns";
import { fr } from "date-fns/locale";
import { Loader2, Send } from "lucide-react";
import { Bar, BarChart, Cell, ResponsiveContainer, Tooltip, XAxis } from "recharts";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Badge } from "@/components/ui/badge";
import { AmanaParcelStatusBadge } from "@/components/amana/AmanaParcelStatusBadge";
import {
  useAmanaDeparturesForDay,
  type AmanaDeparturesSummary,
  type AmanaParcelStatusOption,
} from "@/hooks/useApi";
import { ORDER_STATUSES } from "@/utils/order-utils";
import { cn } from "@/lib/utils";

function dayLabel(ymd: string, pattern: string): string {
  return format(parseISO(ymd), pattern, { locale: fr });
}

function plural(n: number): string {
  return `${n} commande${n === 1 ? "" : "s"}`;
}

type StatProps = {
  label: string;
  count: number;
  hint?: string;
  onClick?: () => void;
};

function Stat({ label, count, hint, onClick }: StatProps) {
  const content = (
    <>
      <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-400">
        {label}
      </span>
      <span
        className={cn(
          "text-xl font-semibold leading-tight tabular-nums",
          count === 0 ? "text-slate-400" : "text-slate-900"
        )}
      >
        {count}
      </span>
      {hint ? <span className="truncate text-[11px] text-slate-500">{hint}</span> : null}
    </>
  );
  if (!onClick) {
    return <div className="flex min-w-0 flex-col px-3 py-1">{content}</div>;
  }
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-w-0 flex-col rounded-md px-3 py-1 text-left transition-colors hover:bg-slate-50"
    >
      {content}
    </button>
  );
}

type CardProps = {
  summary?: AmanaDeparturesSummary;
  isLoading?: boolean;
  onSelectDay: (date: string) => void;
};

export function AmanaDeparturesCard({ summary, isLoading, onSelectDay }: CardProps) {
  if (isLoading || !summary) {
    return (
      <section className="flex h-[112px] items-center justify-center rounded-md border bg-white text-xs text-muted-foreground shadow-sm">
        <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
        Chargement des départs…
      </section>
    );
  }

  const yesterday = summary.days[summary.days.length - 2]?.date;
  const chartData = summary.days.map((d) => ({
    ...d,
    label: dayLabel(d.date, "dd/MM"),
  }));

  return (
    <section
      aria-label="Départs Amana par jour"
      className="flex flex-col gap-2 rounded-md border bg-white px-3 py-2.5 shadow-sm md:flex-row md:items-center"
    >
      <div className="flex shrink-0 items-center gap-1 md:w-[340px]">
        <div className="mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-slate-900 text-white">
          <Send className="h-4 w-4" />
        </div>
        <div className="grid flex-1 grid-cols-3 divide-x divide-slate-100">
          <Stat
            label="Aujourd'hui"
            count={summary.today}
            hint={dayLabel(summary.todayDate, "EEE d MMM")}
            onClick={() => onSelectDay(summary.todayDate)}
          />
          <Stat
            label="Hier"
            count={summary.yesterday}
            hint={yesterday ? dayLabel(yesterday, "EEE d MMM") : undefined}
            onClick={yesterday ? () => onSelectDay(yesterday) : undefined}
          />
          <Stat
            label="Cette semaine"
            count={summary.thisWeek}
            hint={`depuis ${dayLabel(summary.weekStart, "EEE d")}`}
          />
        </div>
      </div>

      <div className="min-w-0 flex-1">
        <p className="mb-0.5 text-[11px] text-slate-500">
          Envoyées par jour · {summary.days.length} derniers jours ({summary.total}) — cliquez sur un
          jour pour voir les commandes
        </p>
        <div className="h-[72px]">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData} margin={{ top: 4, right: 0, left: 0, bottom: 0 }}>
              <XAxis
                dataKey="label"
                tick={{ fontSize: 10, fill: "#94a3b8" }}
                tickLine={false}
                axisLine={false}
                interval="preserveStartEnd"
              />
              <Tooltip
                cursor={{ fill: "#f1f5f9" }}
                labelFormatter={(_, payload) => {
                  const date = payload?.[0]?.payload?.date as string | undefined;
                  return date ? dayLabel(date, "EEEE d MMMM") : "";
                }}
                formatter={(value: number) => [plural(value), "Envoyées"]}
              />
              <Bar
                dataKey="count"
                radius={[3, 3, 0, 0]}
                className="cursor-pointer"
                onClick={(entry: { payload?: { date?: string } }) => {
                  if (entry?.payload?.date) onSelectDay(entry.payload.date);
                }}
              >
                {chartData.map((d) => (
                  <Cell
                    key={d.date}
                    fill={d.date === summary.todayDate ? "#0f172a" : "#94a3b8"}
                  />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </section>
  );
}

type SheetProps = {
  date: string | null;
  onOpenChange: (open: boolean) => void;
  statusCatalog: AmanaParcelStatusOption[];
  onOpenOrder: (orderId: number) => void;
};

export function AmanaDeparturesDaySheet({
  date,
  onOpenChange,
  statusCatalog,
  onOpenOrder,
}: SheetProps) {
  const { data, isLoading, isError } = useAmanaDeparturesForDay(date);
  const rows = data?.data ?? [];

  return (
    <Sheet open={Boolean(date)} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-0 overflow-y-auto sm:max-w-md">
        <SheetHeader className="space-y-1 border-b border-slate-100 pb-4 text-left">
          <SheetTitle>Envoyées le {date ? dayLabel(date, "EEEE d MMMM yyyy") : ""}</SheetTitle>
          <SheetDescription>
            {isLoading ? "Chargement…" : plural(rows.length)} · passées en cours ce jour-là
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 py-3">
          {isLoading ? (
            <div className="flex h-40 items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              Chargement des commandes…
            </div>
          ) : isError ? (
            <p className="py-10 text-center text-sm text-red-600">
              Impossible de charger les commandes
            </p>
          ) : rows.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              Aucune commande envoyée ce jour-là
            </p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {rows.map((row) => {
                const orderStatus =
                  ORDER_STATUSES[row.orderStatus as keyof typeof ORDER_STATUSES];
                return (
                  <li key={row.id}>
                    <button
                      type="button"
                      onClick={() => onOpenOrder(row.id)}
                      className="flex w-full items-start justify-between gap-3 px-1 py-2.5 text-left transition-colors hover:bg-slate-50"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-slate-900">
                          <span className="tabular-nums text-slate-500">#{row.id}</span>{" "}
                          {row.customerName}
                        </p>
                        <p className="truncate text-xs text-slate-500">
                          {[row.city, row.phone].filter(Boolean).join(" · ") || "—"}
                          {" · "}
                          {format(new Date(row.departedAt), "HH:mm")}
                        </p>
                        {row.trackingCode?.trim() ? (
                          <p className="truncate font-mono text-[11px] text-slate-600">
                            {row.trackingCode}
                          </p>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <Badge className={cn("text-[10px]", orderStatus?.color)}>
                          {orderStatus?.label ?? row.orderStatus}
                        </Badge>
                        {row.amanaStatus ? (
                          <AmanaParcelStatusBadge
                            status={row.amanaStatus}
                            catalog={statusCatalog}
                            className="text-[10px]"
                          />
                        ) : null}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
