import { formatExpedieDate } from "@/utils/order-utils";

type LastReturnedAttempt = {
  livreurName?: string;
  endedAt?: string | Date | null;
  note?: string | null;
} | null;

type DejaExpedieHintProps = {
  order: {
    status?: string;
    lastReturnedAttempt?: LastReturnedAttempt;
  };
  className?: string;
  /** Show motif under the hint (default false — Order Management stays compact). */
  showMotif?: boolean;
};

/** Compact hint under status when order was Expédié then restored to Pending. */
export function DejaExpedieHint({ order, className, showMotif = false }: DejaExpedieHintProps) {
  const status = order?.status?.toUpperCase();
  const hint = order?.lastReturnedAttempt;
  if (!hint?.livreurName) return null;
  if (status !== "PENDING" && status !== "REPORTED") return null;

  return (
    <div className={className ?? "mt-0.5 max-w-[140px] truncate text-[10px] leading-tight text-indigo-700"}>
      <p className="truncate" title={`Déjà expédié par ${hint.livreurName}${hint.endedAt ? ` · ${formatExpedieDate(hint.endedAt)}` : ""}`}>
        Déjà · {hint.livreurName}
        {hint.endedAt ? ` · ${formatExpedieDate(hint.endedAt)}` : ""}
      </p>
      {showMotif && hint.note?.trim() ? (
        <p className="mt-0.5 truncate text-[10px] text-indigo-600/90" title={hint.note.trim()}>
          Motif: {hint.note.trim()}
        </p>
      ) : null}
    </div>
  );
}
