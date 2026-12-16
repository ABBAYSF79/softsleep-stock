import { useCallback, useMemo, useState } from "react";
import {
  ClipboardList,
  Copy,
  FileSpreadsheet,
  FileText,
  Loader2,
  RefreshCw,
  Search,
  Truck,
} from "lucide-react";
import { SoftSleepReportDialog } from "@/components/softsleep/SoftSleepReportDialog";
import { format } from "date-fns";
import { toast } from "sonner";
import { MainLayout } from "@/components/layout/MainLayout";
import { FloatingActionBar } from "@/components/common/FloatingActionBar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { PaginationControls } from "@/components/ui/pagination-controls";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useAuth } from "@/contexts/AuthContext";
import { useDebounce } from "@/hooks/useDebounce";
import { useRowSelection } from "@/hooks/useRowSelection";
import {
  DeliveredByCancelledError,
  useSoftSleepDeliveryAttempts,
  useSoftSleepDeliveryOrders,
  useSoftSleepWorkload,
  useUpdateOrderStatus,
  type SoftSleepDeliveryOrderRow,
} from "@/hooks/useApi";
import { buildOrderCopyText, formatPrice } from "@/utils/order-utils";
import { exportOrdersToExcel } from "@/utils/excel-export";
import { exportSelectedOrdersToPdf } from "@/utils/order-management-pdf";
import { cn } from "@/lib/utils";

/** Normalize SoftSleep list rows for copy / Excel / PDF (expects `items`). */
function forExport(order: SoftSleepDeliveryOrderRow | any) {
  const orderItems = Array.isArray(order.orderItems) ? order.orderItems : [];
  const items =
    Array.isArray(order.items) && order.items.length > 0
      ? order.items
      : orderItems.map((item: any) => ({
          id: item.id,
          quantity: item.quantity,
          price: item.price,
          variantId: item.variantId,
          product: item.variant?.product,
          variant: item.variant,
          productId: item.variant?.productId,
        }));
  return { ...order, items, status: order.status || "EXPEDIE" };
}

const SoftSleepDelivery = () => {
  const { user } = useAuth();
  const isAdmin = user?.role === "ADMIN";
  const canView = isAdmin || user?.role === "SUIVI";

  const [searchQuery, setSearchQuery] = useState("");
  const [livreurFilter, setLivreurFilter] = useState<number | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(24);
  const debouncedSearch = useDebounce(searchQuery, 150);

  const [confirmDeliver, setConfirmDeliver] = useState<SoftSleepDeliveryOrderRow | null>(null);
  const [confirmRestore, setConfirmRestore] = useState<SoftSleepDeliveryOrderRow | null>(null);
  const [restoreReason, setRestoreReason] = useState("");
  const [historyOrderId, setHistoryOrderId] = useState<number | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [reportOpen, setReportOpen] = useState(false);

  const { selectedIds, clear: clearSelection, toggleOne, setManySelected } =
    useRowSelection<number>();

  const updateOrderStatus = useUpdateOrderStatus();
  const { data: workload = [], refetch: refetchWorkload } = useSoftSleepWorkload();
  const filters = useMemo(
    () => ({
      page: currentPage,
      limit: itemsPerPage,
      search: debouncedSearch || undefined,
      assignedLivreurId: livreurFilter,
    }),
    [currentPage, itemsPerPage, debouncedSearch, livreurFilter]
  );
  const { data, isLoading, isRefetching, refetch } = useSoftSleepDeliveryOrders(filters);
  const orders = data?.data ?? [];
  const meta = data?.meta ?? { total: 0, page: 1, limit: itemsPerPage, totalPages: 1 };

  const { data: attemptsData, isLoading: attemptsLoading } =
    useSoftSleepDeliveryAttempts(historyOrderId);

  const pageRowIds = useMemo(() => orders.map((o) => Number(o.id)), [orders]);
  const selectedOrders = useMemo(
    () => orders.filter((o) => selectedIds.has(Number(o.id))),
    [orders, selectedIds]
  );
  const selectedOnPageCount = useMemo(() => {
    let count = 0;
    for (const id of pageRowIds) {
      if (selectedIds.has(id)) count += 1;
    }
    return count;
  }, [pageRowIds, selectedIds]);
  const selectAllState: boolean | "indeterminate" = useMemo(() => {
    if (pageRowIds.length === 0) return false;
    if (selectedOnPageCount === 0) return false;
    if (selectedOnPageCount === pageRowIds.length) return true;
    return "indeterminate";
  }, [pageRowIds.length, selectedOnPageCount]);

  const refreshAll = useCallback(async () => {
    await Promise.all([refetch(), refetchWorkload()]);
  }, [refetch, refetchWorkload]);

  const copyToClipboard = useCallback(async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success("Copié");
    } catch {
      toast.error("Échec de la copie");
    }
  }, []);

  const handleBulkCopy = useCallback(async () => {
    if (!selectedOrders.length) return;
    const text = selectedOrders
      .map((o) => buildOrderCopyText(forExport(o)))
      .join("\n\n--------------------------------\n\n");
    await copyToClipboard(text);
    clearSelection();
  }, [selectedOrders, copyToClipboard, clearSelection]);

  const handleBulkExcel = useCallback(async () => {
    if (!selectedOrders.length) return;
    try {
      await exportOrdersToExcel(
        selectedOrders.map(forExport),
        `excel-softsleep-${new Date().toISOString().slice(0, 10)}.xlsx`,
        "softsleep"
      );
      toast.success("Excel SoftSleep exporté");
      clearSelection();
    } catch {
      toast.error("Échec export Excel");
    }
  }, [selectedOrders, clearSelection]);

  const handleBulkPdf = useCallback(async () => {
    if (!selectedOrders.length) return;
    try {
      await exportSelectedOrdersToPdf(
        selectedOrders.map(forExport),
        `softsleep-delivery-${new Date().toISOString().slice(0, 10)}.pdf`,
        {
          title: "SoftSleep Delivery — Expédié",
          filterLines: [
            livreurFilter
              ? `Livreur: ${
                  workload.find((w) => w.livreurId === livreurFilter)?.name ?? livreurFilter
                }`
              : "Livreur: tous",
          ],
        }
      );
      toast.success("PDF exporté");
      clearSelection();
    } catch {
      toast.error("Échec export PDF");
    }
  }, [selectedOrders, clearSelection, livreurFilter, workload]);

  const runStatus = async (
    order: SoftSleepDeliveryOrderRow,
    status: string,
    extra?: { restoreReason?: string }
  ) => {
    setBusyId(order.id);
    try {
      await updateOrderStatus.mutateAsync({
        id: order.id,
        status,
        ...(extra?.restoreReason ? { restoreReason: extra.restoreReason } : {}),
      });
      toast.success(
        status === "DELIVERED"
          ? `Commande #${order.id} livrée`
          : `Commande #${order.id} remise en pending`
      );
      await refreshAll();
    } catch (error: any) {
      if (error instanceof DeliveredByCancelledError) return;
      toast.error(error?.response?.data?.error || "Échec de la mise à jour");
    } finally {
      setBusyId(null);
      setConfirmDeliver(null);
      setConfirmRestore(null);
      setRestoreReason("");
    }
  };

  if (!canView) {
    return (
      <MainLayout>
        <p className="text-sm text-muted-foreground">Accès réservé Admin / Suivi.</p>
      </MainLayout>
    );
  }

  return (
    <MainLayout>
      <div className={selectedIds.size ? "space-y-3 pb-24" : "space-y-3"}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-2xl font-bold">
              <Truck className="h-6 w-6 text-indigo-600" />
              SoftSleep Delivery
            </h1>
            <p className="text-sm text-muted-foreground">
              Commandes Expédié — filtrez par livreur pour voir qui a quoi.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setReportOpen(true)}
              className="border-indigo-200 text-indigo-800 hover:bg-indigo-50"
            >
              <ClipboardList className="mr-2 h-4 w-4" />
              Rapport
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void refreshAll()}
              disabled={isRefetching}
              className="border-slate-200"
            >
              {isRefetching ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="mr-2 h-4 w-4" />
              )}
              Actualiser
            </Button>
          </div>
        </div>

        <div className="mb-2 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              setLivreurFilter(null);
              setCurrentPage(1);
            }}
            className={cn(
              "rounded-full border px-3 py-1.5 text-sm transition",
              livreurFilter == null
                ? "border-indigo-500 bg-indigo-50 text-indigo-900"
                : "border-slate-200 hover:border-slate-300"
            )}
          >
            Tous · {workload.reduce((s, w) => s + w.expedieCount, 0)}
          </button>
          {workload.map((row) => (
            <button
              key={row.livreurId}
              type="button"
              onClick={() => {
                setLivreurFilter(row.livreurId);
                setCurrentPage(1);
              }}
              className={cn(
                "rounded-full border px-3 py-1.5 text-sm transition",
                livreurFilter === row.livreurId
                  ? "border-indigo-500 bg-indigo-50 text-indigo-900"
                  : "border-slate-200 hover:border-slate-300"
              )}
            >
              {row.name}
              <Badge variant="secondary" className="ml-2">
                {row.expedieCount}
              </Badge>
            </button>
          ))}
        </div>

        <div className="mb-2 flex flex-wrap items-center gap-3">
          <div className="relative max-w-md flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <Input
              placeholder="Recherche client, téléphone, #commande…"
              className="pl-10"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setCurrentPage(1);
              }}
            />
          </div>
          {orders.length > 0 && (
            <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-700">
              <Checkbox
                checked={selectAllState}
                onCheckedChange={(checked) => {
                  setManySelected(pageRowIds, checked === true);
                }}
                aria-label="Tout sélectionner sur cette page"
              />
              Tout sélectionner
            </label>
          )}
        </div>

        {isLoading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Chargement…
          </div>
        ) : orders.length === 0 ? (
          <div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">
            Aucune commande Expédié pour ce filtre.
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {orders.map((order) => {
              const selected = selectedIds.has(Number(order.id));
              return (
                <div
                  key={order.id}
                  className={cn(
                    "rounded-lg border bg-white p-4 shadow-sm",
                    selected
                      ? "border-indigo-400 bg-indigo-50/30"
                      : "border-slate-200"
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-start gap-2">
                      <Checkbox
                        checked={selected}
                        onCheckedChange={() => toggleOne(Number(order.id))}
                        aria-label={`Sélectionner commande ${order.id}`}
                        className="mt-1 shrink-0"
                      />
                      <div className="min-w-0">
                        <p className="text-xs text-muted-foreground">#{order.id}</p>
                        <p className="font-semibold text-slate-900">{order.customerName}</p>
                        <p className="truncate text-sm text-slate-600">
                          {order.city || "—"} · {order.phone || "—"}
                        </p>
                      </div>
                    </div>
                    <Badge className="shrink-0 bg-indigo-100 text-indigo-800 hover:bg-indigo-100">
                      Expédié
                    </Badge>
                  </div>

                  <div className="mt-3 space-y-1 text-sm">
                    <p>
                      <span className="text-muted-foreground">Livreur · </span>
                      <span className="font-medium text-indigo-800">
                        {order.assignedLivreur?.name || "—"}
                      </span>
                    </p>
                    <p>
                      <span className="text-muted-foreground">Depuis · </span>
                      {order.expedieAt
                        ? format(new Date(order.expedieAt), "dd/MM/yyyy HH:mm")
                        : "—"}
                    </p>
                    <p>
                      <span className="text-muted-foreground">Total · </span>
                      {formatPrice(order.totalAmount)} MAD
                    </p>
                    <p>
                      <span className="text-muted-foreground">Tentatives · </span>
                      {order.attemptCount ?? "—"}
                    </p>
                  </div>

                  <div className="mt-4 flex flex-wrap gap-2">
                    {isAdmin && (
                      <>
                        <Button
                          size="sm"
                          className="bg-emerald-600 hover:bg-emerald-700"
                          disabled={busyId === order.id}
                          onClick={() => setConfirmDeliver(order)}
                        >
                          Livré
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busyId === order.id}
                          onClick={() => setConfirmRestore(order)}
                        >
                          Remettre pending
                        </Button>
                      </>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setHistoryOrderId(order.id)}
                    >
                      Historique
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className="mt-6">
          <PaginationControls
            currentPage={meta.page}
            totalPages={meta.totalPages}
            onPageChange={setCurrentPage}
            itemsPerPage={meta.limit}
            onItemsPerPageChange={(limit) => {
              setItemsPerPage(limit);
              setCurrentPage(1);
            }}
            totalItems={meta.total}
            startIndex={meta.total === 0 ? 0 : (meta.page - 1) * meta.limit + 1}
            endIndex={Math.min(meta.page * meta.limit, meta.total)}
          />
        </div>
      </div>

      <FloatingActionBar open={selectedIds.size > 0}>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
          <Badge variant="secondary" className="tabular-nums">
            {selectedIds.size} sélectionnée{selectedIds.size > 1 ? "s" : ""}
          </Badge>
          <Button type="button" variant="outline" size="sm" onClick={() => clearSelection()}>
            Effacer
          </Button>
        </div>
        <div className="grid w-full grid-cols-1 gap-2 sm:w-auto sm:grid-cols-3">
          <Button
            type="button"
            size="sm"
            onClick={() => void handleBulkCopy()}
            disabled={selectedOrders.length === 0}
          >
            <Copy className="mr-2 h-4 w-4" />
            Copier
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void handleBulkExcel()}
            disabled={selectedOrders.length === 0}
          >
            <FileSpreadsheet className="mr-2 h-4 w-4" />
            Excel SoftSleep
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void handleBulkPdf()}
            disabled={selectedOrders.length === 0}
          >
            <FileText className="mr-2 h-4 w-4" />
            PDF
          </Button>
        </div>
      </FloatingActionBar>

      <AlertDialog
        open={Boolean(confirmDeliver)}
        onOpenChange={(open) => !open && setConfirmDeliver(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Marquer livré ?</AlertDialogTitle>
            <AlertDialogDescription>
              Commande #{confirmDeliver?.id} —{" "}
              {confirmDeliver?.assignedLivreur?.name || "livreur"}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Annuler</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => confirmDeliver && void runStatus(confirmDeliver, "DELIVERED")}
            >
              Confirmer
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={Boolean(confirmRestore)}
        onOpenChange={(open) => {
          if (!open) {
            setConfirmRestore(null);
            setRestoreReason("");
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remettre en pending ?</AlertDialogTitle>
            <AlertDialogDescription>
              La tentative reste dans l&apos;historique. Indiquez le motif (obligatoire).
            </AlertDialogDescription>
          </AlertDialogHeader>
          <textarea
            value={restoreReason}
            onChange={(e) => setRestoreReason(e.target.value)}
            rows={3}
            placeholder="Ex: client absent, adresse incorrecte, refus…"
            className="flex min-h-[88px] w-full rounded-md border border-slate-200 bg-background px-3 py-2 text-sm"
          />
          <AlertDialogFooter>
            <AlertDialogCancel>Annuler</AlertDialogCancel>
            <AlertDialogAction
              disabled={!restoreReason.trim()}
              onClick={(e) => {
                if (!restoreReason.trim() || !confirmRestore) {
                  e.preventDefault();
                  toast.error("Le motif est obligatoire");
                  return;
                }
                void runStatus(confirmRestore, "PENDING", {
                  restoreReason: restoreReason.trim(),
                });
              }}
            >
              Confirmer
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <SoftSleepReportDialog open={reportOpen} onOpenChange={setReportOpen} />

      <Sheet
        open={historyOrderId != null}
        onOpenChange={(open) => !open && setHistoryOrderId(null)}
      >
        <SheetContent className="w-full overflow-y-auto sm:max-w-md">
          <SheetHeader>
            <SheetTitle>Tentatives · #{historyOrderId}</SheetTitle>
          </SheetHeader>
          <div className="mt-4 space-y-3">
            {attemptsLoading ? (
              <p className="text-sm text-muted-foreground">Chargement…</p>
            ) : (attemptsData?.attempts?.length ?? 0) === 0 ? (
              <p className="text-sm text-muted-foreground">Aucune tentative.</p>
            ) : (
              attemptsData!.attempts.map((a) => (
                <div key={a.id} className="rounded-md border p-3 text-sm">
                  <div className="flex justify-between gap-2">
                    <span className="font-medium">#{a.attemptNumber}</span>
                    <Badge variant="outline">{a.result}</Badge>
                  </div>
                  <p className="mt-1 text-slate-700">{a.livreur.name}</p>
                  <p className="text-xs text-muted-foreground">
                    Début {format(new Date(a.startedAt), "dd/MM/yyyy HH:mm")}
                    {a.endedAt
                      ? ` · Fin ${format(new Date(a.endedAt), "dd/MM/yyyy HH:mm")}`
                      : ""}
                  </p>
                  {a.note?.trim() ? (
                    <p className="mt-1 text-xs text-indigo-800">Motif: {a.note.trim()}</p>
                  ) : null}
                </div>
              ))
            )}
          </div>
        </SheetContent>
      </Sheet>
    </MainLayout>
  );
};

export default SoftSleepDelivery;
