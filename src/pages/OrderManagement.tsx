import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { MainLayout } from "@/components/layout/MainLayout";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PaginationControls } from "@/components/ui/pagination-controls";
import { DeleteConfirmDialog } from "@/components/common/DeleteConfirmDialog";
import { FloatingActionBar } from "@/components/common/FloatingActionBar";
import { OrderManagementDialog } from "@/components/orders/OrderManagementDialog";
import { OrderGuaranteeDialog } from "@/components/orders/OrderGuaranteeDialog";
import { OrderTicketDialog } from "@/components/orders/OrderTicketDialog";
import { DuplicateOrderDialog } from "@/components/orders/DuplicateOrderDialog";
import { SuiviWhatsAppDialog } from "@/components/orders/SuiviWhatsAppDialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAuth } from "@/contexts/AuthContext";
import {
  useDeleteOrder,
  useDeliveryServices,
  useDuplicateOrder,
  usePaginatedOrders,
  useUpdateOrderStatus,
  useUsers,
} from "@/hooks/useApi";
import { useDebounce } from "@/hooks/useDebounce";
import { useRowSelection } from "@/hooks/useRowSelection";
import { ORDER_STATUSES, formatPrice, formatReportDate, formatVariantDetails, getProductName } from "@/utils/order-utils";
import { ReportedUntilChip } from "@/components/orders/ReportDateFields";

const REPORT_DUE_FILTER = "REPORTED_DUE";
import { cn } from "@/lib/utils";
import { exportOrdersToExcel } from "@/utils/excel-export";
import { exportSelectedOrdersToPdf } from "@/utils/order-management-pdf";
import { OrderFollowUpSheet } from "@/components/orders/OrderFollowUpSheet";
import { AmanaTrackingSheet } from "@/components/orders/AmanaTrackingSheet";
import { OrderManagementToolbar } from "@/components/orders/OrderManagementToolbar";
import { OrderQuickStatusControl } from "@/components/orders/OrderQuickStatusControl";
import Barcode from "react-barcode";
import { toast } from "sonner";
import { BadgeCheck, Barcode as BarcodeIcon, CalendarClock, Copy, CopyPlus, Eye, FileSpreadsheet, FileText, History, MessageCircle, MessageSquare, MoreHorizontal, Pencil, Printer, Trash2, Truck } from "lucide-react";
import { DateRange } from "react-day-picker";
import { endOfDay, endOfMonth, format, startOfDay, startOfMonth, subDays, subMonths } from "date-fns";
import { canTrackAmanaOrder } from "@/utils/amanaTracking";

/** Amana tracking needs a working proxy on the backend — set to true to show the icon again. */
const SHOW_AMANA_TRACKING = false;

const OrderManagement = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const isAdmin = user?.role === "ADMIN";
  const isLivreur = user?.role === "LIVREUR";
  const isSuivi = user?.role === "SUIVI";
  const isSales = user?.role === "SALES";

  const updateOrderStatus = useUpdateOrderStatus();
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [viewingOrder, setViewingOrder] = useState<any>(null);

  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [deletingOrder, setDeletingOrder] = useState<any>(null);
  const [isDuplicateDialogOpen, setIsDuplicateDialogOpen] = useState(false);
  const [duplicatingOrder, setDuplicatingOrder] = useState<any>(null);
  const duplicateOrderMutation = useDuplicateOrder();
  const [isTicketOpen, setIsTicketOpen] = useState(false);
  const [ticketOrder, setTicketOrder] = useState<any>(null);
  const [isGuaranteeOpen, setIsGuaranteeOpen] = useState(false);
  const [guaranteeOrder, setGuaranteeOrder] = useState<any>(null);

  const [barcodeValue, setBarcodeValue] = useState<string | null>(null);
  const [suiviOrder, setSuiviOrder] = useState<any>(null);
  const [isSuiviOpen, setIsSuiviOpen] = useState(false);
  const [trackingOrder, setTrackingOrder] = useState<any>(null);
  const [isTrackingOpen, setIsTrackingOpen] = useState(false);
  const [whatsappOrder, setWhatsappOrder] = useState<any>(null);
  const [isWhatsappOpen, setIsWhatsappOpen] = useState(false);

  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);

  const { data: users } = useUsers({ enabled: isAdmin });

  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [salesmanIdFilter, setSalesmanIdFilter] = useState<string>("all");
  const [deliveryServiceIdFilter, setDeliveryServiceIdFilter] = useState<string>("all");
  const [cityFilter, setCityFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [dateFilter, setDateFilter] = useState<string>("last3months");
  const [customDateRange, setCustomDateRange] = useState<DateRange | undefined>();

  const debouncedSearch = useDebounce(searchQuery, 150);

  const dateParams = useMemo(() => {
    if (dateFilter === "all") return {};

    const now = new Date();

    if (dateFilter === "custom") {
      if (!customDateRange?.from || !customDateRange?.to) return {};
      const from = startOfDay(customDateRange.from);
      const to = endOfDay(customDateRange.to);
      return { startDate: from.toISOString(), endDate: to.toISOString() };
    }

    if (dateFilter === "today") {
      const from = startOfDay(now);
      const to = endOfDay(now);
      return { startDate: from.toISOString(), endDate: to.toISOString() };
    }

    if (dateFilter === "yesterday") {
      const d = subDays(now, 1);
      const from = startOfDay(d);
      const to = endOfDay(d);
      return { startDate: from.toISOString(), endDate: to.toISOString() };
    }

    if (dateFilter === "last7days") {
      const from = startOfDay(subDays(now, 6));
      const to = endOfDay(now);
      return { startDate: from.toISOString(), endDate: to.toISOString() };
    }

    if (dateFilter === "last3months") {
      const from = startOfDay(subMonths(now, 3));
      const to = endOfDay(now);
      return { startDate: from.toISOString(), endDate: to.toISOString() };
    }

    if (dateFilter === "thisMonth") {
      const from = startOfMonth(now);
      const to = endOfDay(endOfMonth(now));
      return { startDate: from.toISOString(), endDate: to.toISOString() };
    }

    return {};
  }, [dateFilter, customDateRange]);

  const { data: deliveryServices = [] } = useDeliveryServices();

  const cityOptions = useMemo(() => {
    if (deliveryServiceIdFilter === "all") return [];
    const service = (deliveryServices as any[]).find(
      (s) => String(s.id) === String(deliveryServiceIdFilter)
    );
    const cities: string[] = Array.isArray(service?.cities) ? service.cities : [];
    return [...cities]
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b, "fr"))
      .map((city) => ({ label: city, value: city }));
  }, [deliveryServices, deliveryServiceIdFilter]);

  const handleDeliveryServiceIdFilterChange = (value: string) => {
    setDeliveryServiceIdFilter(value);
    setCityFilter("all");
  };

  const activeFiltersCount = useMemo(() => {
    let count = 0;
    if (searchQuery.trim()) count += 1;
    if (statusFilter !== "all") count += 1;
    if (isAdmin && salesmanIdFilter !== "all") count += 1;
    if (deliveryServiceIdFilter !== "all") count += 1;
    if (cityFilter !== "all") count += 1;
    if (dateFilter !== "last3months") count += 1;
    return count;
  }, [
    searchQuery,
    statusFilter,
    isAdmin,
    salesmanIdFilter,
    deliveryServiceIdFilter,
    cityFilter,
    dateFilter,
  ]);

  const clearFilters = () => {
    setSearchQuery("");
    setStatusFilter("all");
    setSalesmanIdFilter("all");
    setDeliveryServiceIdFilter("all");
    setCityFilter("all");
    setDateFilter("last3months");
    setCustomDateRange(undefined);
  };

  const paginatedFilters = useMemo(
    () => ({
      page: currentPage,
      limit: itemsPerPage,
      ...(statusFilter === REPORT_DUE_FILTER
        ? { status: "REPORTED", reportDue: "true" }
        : { status: statusFilter }),
      search: debouncedSearch,
      ...(isAdmin && salesmanIdFilter !== "all" ? { salesmanId: salesmanIdFilter } : {}),
      ...(deliveryServiceIdFilter !== "all" ? { deliveryServiceId: deliveryServiceIdFilter } : {}),
      ...(cityFilter !== "all" ? { city: cityFilter } : {}),
      ...dateParams,
    }),
    [
      currentPage,
      itemsPerPage,
      debouncedSearch,
      statusFilter,
      isAdmin,
      salesmanIdFilter,
      deliveryServiceIdFilter,
      cityFilter,
      dateParams,
    ]
  );

  const { data: ordersData, isLoading, error, refetch, isRefetching } = usePaginatedOrders(paginatedFilters);
  const orders = ordersData?.data || [];
  const meta = ordersData?.meta || { total: 0, page: 1, limit: itemsPerPage, totalPages: 0 };

  const deleteOrderMutation = useDeleteOrder();
  const { selectedIds, clear: clearSelection, toggleOne, setManySelected } = useRowSelection<number>();
  const selectedOrders = useMemo(
    () => orders.filter((o: any) => selectedIds.has(Number(o.id))),
    [orders, selectedIds]
  );

  const handleNewOrder = () => {
    setViewingOrder(null);
    setIsDialogOpen(true);
  };

  const handleViewOrder = (order: any) => {
    setViewingOrder(order);
    setIsDialogOpen(true);
  };

  const handleOpenSuivi = useCallback((order: any) => {
    setSuiviOrder(order);
    setIsSuiviOpen(true);
  }, []);

  const handleOpenAmanaTracking = useCallback((order: any) => {
    setTrackingOrder(order);
    setIsTrackingOpen(true);
  }, []);

  const handleOpenWhatsApp = useCallback((order: any) => {
    setWhatsappOrder(order);
    setIsWhatsappOpen(true);
  }, []);

  const handleQuickStatusChange = useCallback(
    async (args: {
      id: number;
      status: string;
      trackingCode?: string;
      reportedUntil?: string;
      reportReason?: string;
      assignedLivreurId?: number;
      restoreReason?: string;
    }) => {
      await updateOrderStatus.mutateAsync(args);
      toast.success(
        args.reportedUntil
          ? `Order #${args.id} reportée au ${formatReportDate(`${args.reportedUntil}T12:00:00Z`)}`
          : args.status === "EXPEDIE"
            ? `Order #${args.id} → Expédié`
            : args.restoreReason
              ? `Order #${args.id} remise en Pending`
              : `Order #${args.id} → ${args.status}`
      );
      refetch();
    },
    [updateOrderStatus, refetch]
  );

  const handleDialogClose = (open: boolean) => {
    if (!open) {
      setViewingOrder(null);
    }
    setIsDialogOpen(open);
  };

  const handleDeleteClick = useCallback((order: any) => {
    setDeletingOrder(order);
    setIsDeleteDialogOpen(true);
  }, []);

  const handleConfirmDelete = (password: string) => {
    if (!deletingOrder) return;
    deleteOrderMutation.mutate(
      { id: deletingOrder.id, password },
      {
        onSuccess: () => {
          setIsDeleteDialogOpen(false);
          setDeletingOrder(null);
        },
      }
    );
  };

  const handleDuplicateClick = useCallback((order: any) => {
    setDuplicatingOrder(order);
    setIsDuplicateDialogOpen(true);
  }, []);

  const handleConfirmDuplicate = (count: number) => {
    if (!duplicatingOrder) return;
    duplicateOrderMutation.mutate(
      { id: Number(duplicatingOrder.id), count },
      {
        onSuccess: () => {
          setIsDuplicateDialogOpen(false);
          setDuplicatingOrder(null);
        },
      }
    );
  };

  const copyToClipboard = useCallback(async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success("Copied");
    } catch {
      toast.error("Failed to copy");
    }
  }, []);

  const buildOrderCopyText = useCallback((order: any) => {
    const lines: string[] = [];
    const items = Array.isArray(order.items) ? order.items : [];
    const supplementaryItems = Array.isArray(order.pillowItems) ? order.pillowItems : [];
    const salesNote = typeof order.note === "string" ? order.note.trim() : "";
    const livreurNote = typeof order.livreurNote === "string" ? order.livreurNote.trim() : "";

    lines.push(`Commande #${order.id ?? "-"}`);
    lines.push(`Client: ${order.customerName || "-"}`);
    lines.push(`Tél: ${order.phone || "-"}`);
    lines.push(`Ville: ${order.city || "-"}`);
    lines.push(`Adresse: ${order.address || "-"}`);
    lines.push(`Prix: ${formatPrice(order.totalAmount)} MAD`);
    lines.push("Produits:");

    for (const it of items) {
      const name = getProductName(it);
      const variant = formatVariantDetails(it);
      const qty = it.quantity ?? 0;
      lines.push(`- ${qty}x ${name} (${variant})`);
    }

    for (const it of supplementaryItems) {
      const name = it.pillowName || "Produit supplémentaire";
      const qty = it.quantity ?? 0;
      lines.push(`- ${qty}x ${name} (supplimentaire)`);
    }

    if (items.length === 0 && supplementaryItems.length === 0) {
      lines.push("-");
    }

    if (salesNote) lines.push(`Note sales: ${salesNote}`);
    if (livreurNote) lines.push(`Note livreur: ${livreurNote}`);
    if (!salesNote && !livreurNote) lines.push("Note: —");

    return lines.join("\n");
  }, []);

  const handleToggleSelected = useCallback((id: number) => {
    toggleOne(Number(id));
  }, [toggleOne]);

  const handleOpenBarcode = useCallback((value: string) => {
    setBarcodeValue(value);
  }, []);

  const handlePrintOrder = useCallback((order: any) => {
    setTicketOrder(order);
    setIsTicketOpen(true);
  }, []);

  const handleOpenGuarantee = useCallback((order: any) => {
    setGuaranteeOrder(order);
    setIsGuaranteeOpen(true);
  }, []);

  const handleNavigateAdvanced = useCallback((id: number) => {
    navigate(`/advanced-edit?orderId=${id}`);
  }, [navigate]);

  const handleNavigateQuickEdit = useCallback((id: number) => {
    navigate(`/quick-edit?orderId=${id}`);
  }, [navigate]);

  const handleCopyOrderInfo = useCallback((order: any) => {
    copyToClipboard(buildOrderCopyText(order));
  }, [buildOrderCopyText, copyToClipboard]);

  const handleBulkCopy = useCallback(async () => {
    const text = selectedOrders
      .map((o: any) => buildOrderCopyText(o))
      .join("\n\n--------------------------------\n\n");
    await copyToClipboard(text);
    clearSelection();
  }, [selectedOrders, buildOrderCopyText, copyToClipboard, clearSelection]);

  const handleBulkExcelAmana = useCallback(async () => {
    if (!selectedOrders.length) return;
    try {
      await exportOrdersToExcel(
        selectedOrders,
        `depot-amana-${new Date().toISOString().slice(0, 10)}.xlsx`,
        'amana'
      );
      toast.success("Excel Amana exported");
      clearSelection();
    } catch {
      toast.error("Failed to export Excel Amana");
    }
  }, [selectedOrders, clearSelection]);

  const handleBulkExcelSoftsleep = useCallback(async () => {
    if (!selectedOrders.length) return;
    try {
      await exportOrdersToExcel(
        selectedOrders,
        `excel-softsleep-${new Date().toISOString().slice(0, 10)}.xlsx`,
        'softsleep'
      );
      toast.success("Excel SoftSleep exported");
      clearSelection();
    } catch {
      toast.error("Failed to export Excel SoftSleep");
    }
  }, [selectedOrders, clearSelection]);

  const handleBulkPdf = useCallback(async () => {
    if (!selectedOrders.length) return;
    try {
      await exportSelectedOrdersToPdf(
        selectedOrders,
        `orders-selected-${new Date().toISOString().slice(0, 10)}.pdf`
      );
      toast.success("PDF exported");
      clearSelection();
    } catch {
      toast.error("Failed to export PDF");
    }
  }, [selectedOrders, clearSelection]);

  const handlePageChange = (page: number) => {
    setCurrentPage(page);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleItemsPerPageChange = (items: number) => {
    setItemsPerPage(items);
    setCurrentPage(1);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  useEffect(() => {
    if (cityFilter === "all") return;
    const stillValid = cityOptions.some((option) => option.value === cityFilter);
    if (!stillValid) setCityFilter("all");
  }, [cityFilter, cityOptions]);

  useEffect(() => {
    setCurrentPage(1);
  }, [
    searchQuery,
    statusFilter,
    salesmanIdFilter,
    deliveryServiceIdFilter,
    cityFilter,
    dateFilter,
    dateParams,
  ]);

  useEffect(() => {
    clearSelection();
  }, [
    currentPage,
    itemsPerPage,
    searchQuery,
    statusFilter,
    salesmanIdFilter,
    deliveryServiceIdFilter,
    cityFilter,
    dateFilter,
    dateParams,
    clearSelection,
  ]);

  const pageRowIds = useMemo(() => orders.map((o: any) => Number(o.id)).filter((n: number) => Number.isFinite(n)), [orders]);

  const pageSelectedCount = useMemo(() => {
    let count = 0;
    for (const id of pageRowIds) {
      if (selectedIds.has(id)) count += 1;
    }
    return count;
  }, [pageRowIds, selectedIds]);

  const selectAllState: boolean | "indeterminate" = useMemo(() => {
    if (pageRowIds.length === 0) return false;
    if (pageSelectedCount === 0) return false;
    if (pageSelectedCount === pageRowIds.length) return true;
    return "indeterminate";
  }, [pageRowIds.length, pageSelectedCount]);

  if (isLoading) {
    return (
      <MainLayout>
        <div className="flex items-center justify-center h-full">
          <div className="text-lg">Loading orders...</div>
        </div>
      </MainLayout>
    );
  }

  if (error) {
    return (
      <MainLayout>
        <div className="flex flex-col items-center justify-center h-[50vh] gap-4">
          <div className="text-lg text-red-600 font-medium">Error loading orders</div>
          <p className="text-gray-500">
            {(error as any)?.response?.data?.error || (error as Error).message}
          </p>
          <Button onClick={() => refetch()} variant="outline" disabled={isRefetching}>
            {isRefetching ? "Retrying..." : "Try Again"}
          </Button>
        </div>
      </MainLayout>
    );
  }

  return (
    <MainLayout>
      <div className={selectedIds.size ? "space-y-3 pb-24" : "space-y-3"}>
        <OrderManagementToolbar
          totalOrders={meta.total}
          subtitle={
            isLivreur || isSuivi ? "Assigned delivery services" : "Create, review & manage"
          }
          isAdmin={isAdmin}
          isLivreur={isLivreur}
          isRefetching={isRefetching}
          onRefresh={() => refetch()}
          onAddOrder={handleNewOrder}
          searchQuery={searchQuery}
          onSearchQueryChange={setSearchQuery}
          statusFilter={statusFilter}
          onStatusFilterChange={setStatusFilter}
          salesmanIdFilter={salesmanIdFilter}
          onSalesmanIdFilterChange={setSalesmanIdFilter}
          deliveryServiceIdFilter={deliveryServiceIdFilter}
          onDeliveryServiceIdFilterChange={handleDeliveryServiceIdFilterChange}
          cityFilter={cityFilter}
          onCityFilterChange={setCityFilter}
          dateFilter={dateFilter}
          onDateFilterChange={setDateFilter}
          customDateRange={customDateRange}
          onCustomDateRangeChange={setCustomDateRange}
          salesmanOptions={
            Array.isArray(users)
              ? users
                  .filter((u: any) => u.active !== false && u.role !== "ADMIN")
                  .map((u: any) => ({ label: u.name, value: String(u.id) }))
              : []
          }
          deliveryServiceOptions={
            Array.isArray(deliveryServices)
              ? deliveryServices.map((service: any) => ({
                  label: service.name,
                  value: String(service.id),
                }))
              : []
          }
          cityOptions={cityOptions}
          activeFiltersCount={activeFiltersCount}
          onClearFilters={clearFilters}
        />

        <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none]" role="group" aria-label="Filtre rapide par statut">
          {[{ value: "all", label: "Tous", color: "" }, ...Object.values(ORDER_STATUSES)].map((s) => {
            const active = statusFilter === s.value;
            return (
              <button
                key={s.value}
                type="button"
                onClick={() => setStatusFilter(s.value)}
                aria-pressed={active}
                className={cn(
                  "h-8 shrink-0 rounded-full border px-3 text-xs font-medium transition-colors",
                  active
                    ? s.value === "all"
                      ? "border-slate-900 bg-slate-900 text-white"
                      : cn(s.color, "border-transparent font-semibold ring-1 ring-inset ring-black/10")
                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                )}
              >
                {s.label}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setStatusFilter(REPORT_DUE_FILTER)}
            aria-pressed={statusFilter === REPORT_DUE_FILTER}
            title="Commandes reportées dont la date est aujourd'hui ou dépassée"
            className={cn(
              "inline-flex h-8 shrink-0 items-center gap-1 rounded-full border px-3 text-xs font-medium transition-colors",
              statusFilter === REPORT_DUE_FILTER
                ? "border-transparent bg-red-100 font-semibold text-red-800 ring-1 ring-inset ring-black/10"
                : "border-red-200 bg-white text-red-700 hover:bg-red-50"
            )}
          >
            <CalendarClock className="h-3.5 w-3.5" />
            Reportés à relancer
          </button>
        </div>

        {/* Orders table */}
        <Card className="overflow-hidden border-gray-200 shadow-sm">
          <CardContent className="p-0">
            <div className="space-y-3 p-3 md:hidden">
              {orders.length === 0 ? (
                <div className="py-12 text-center text-sm text-muted-foreground">
                  No orders match your filters.
                </div>
              ) : (
                orders.map((order) => (
                  <OrderMobileCard
                    key={order.id}
                    order={order}
                    isAdmin={isAdmin}
                    isLivreur={isLivreur}
                    isSuivi={isSuivi}
                    isSales={isSales}
                    isSelected={selectedIds.has(Number(order.id))}
                    statusBusy={updateOrderStatus.isPending}
                    onRowClick={handleViewOrder}
                    onToggleSelected={handleToggleSelected}
                    onCopyPhone={copyToClipboard}
                    onCopyTracking={copyToClipboard}
                    onOpenBarcode={handleOpenBarcode}
                    onPrintOrder={handlePrintOrder}
                    onOpenGuarantee={handleOpenGuarantee}
                    onOpenSuivi={handleOpenSuivi}
                    onOpenAmanaTracking={handleOpenAmanaTracking}
                    onOpenWhatsApp={handleOpenWhatsApp}
                    onNavigateAdvanced={handleNavigateAdvanced}
                    onNavigateQuickEdit={handleNavigateQuickEdit}
                    onDuplicate={handleDuplicateClick}
                    onDelete={handleDeleteClick}
                    onCopyOrderInfo={handleCopyOrderInfo}
                    onQuickStatusChange={handleQuickStatusChange}
                  />
                ))
              )}
            </div>

            <div className="hidden overflow-x-auto md:block">
              <Table className="text-[13px] text-slate-700">
                <TableHeader className="sticky top-0 z-10 bg-slate-100/95 backdrop-blur [&_th]:tracking-[0.06em]">
                  <TableRow className="border-b border-gray-200 bg-gray-50/90 hover:bg-gray-50/90">
                    <TableHead className="h-10 w-10 px-3">
                      {!isLivreur && (
                        <div className="flex items-center justify-center">
                          <Checkbox
                            checked={selectAllState}
                            onCheckedChange={(checked) => {
                              setManySelected(pageRowIds, Boolean(checked));
                            }}
                            onClick={(e) => e.stopPropagation()}
                            aria-label="Select all rows"
                          />
                        </div>
                      )}
                    </TableHead>
                    <TableHead className="h-10 px-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Order
                    </TableHead>
                    <TableHead className="h-10 px-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Customer
                    </TableHead>
                    <TableHead className="h-10 px-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      City
                    </TableHead>
                    <TableHead className="h-10 px-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Status
                    </TableHead>
                    <TableHead className="h-10 px-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Date
                    </TableHead>
                    <TableHead className="h-10 px-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Price
                    </TableHead>
                    <TableHead className="h-10 px-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Product
                    </TableHead>
                    <TableHead className="h-10 w-[120px] px-3 text-right text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Actions
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {orders.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={9}
                        className="py-16 text-center text-sm text-muted-foreground"
                      >
                        No orders match your filters.
                      </TableCell>
                    </TableRow>
                  ) : (
                    orders.map((order: any) => (
                      <OrderRow
                        key={order.id}
                        order={order}
                        isAdmin={isAdmin}
                        isLivreur={isLivreur}
                        isSuivi={isSuivi}
                        isSales={isSales}
                        isSelected={selectedIds.has(Number(order.id))}
                        statusBusy={updateOrderStatus.isPending}
                        onRowClick={handleViewOrder}
                        onToggleSelected={handleToggleSelected}
                        onCopyPhone={copyToClipboard}
                        onCopyTracking={copyToClipboard}
                        onOpenBarcode={handleOpenBarcode}
                        onPrintOrder={handlePrintOrder}
                        onOpenGuarantee={handleOpenGuarantee}
                        onOpenSuivi={handleOpenSuivi}
                        onOpenAmanaTracking={handleOpenAmanaTracking}
                        onOpenWhatsApp={handleOpenWhatsApp}
                        onNavigateAdvanced={handleNavigateAdvanced}
                        onNavigateQuickEdit={handleNavigateQuickEdit}
                        onDuplicate={handleDuplicateClick}
                        onDelete={handleDeleteClick}
                        onCopyOrderInfo={handleCopyOrderInfo}
                        onQuickStatusChange={handleQuickStatusChange}
                      />
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>

        <PaginationControls
          currentPage={currentPage}
          totalPages={meta.totalPages}
          onPageChange={handlePageChange}
          itemsPerPage={itemsPerPage}
          onItemsPerPageChange={handleItemsPerPageChange}
          totalItems={meta.total}
          startIndex={(currentPage - 1) * itemsPerPage}
          endIndex={Math.min(currentPage * itemsPerPage, meta.total)}
        />
      </div>

      <OrderManagementDialog open={isDialogOpen} onOpenChange={handleDialogClose} order={viewingOrder} />
      <OrderTicketDialog
        open={isTicketOpen}
        onOpenChange={setIsTicketOpen}
        order={ticketOrder}
        requireInProcessTracking={false}
      />
      <OrderGuaranteeDialog
        open={isGuaranteeOpen}
        onOpenChange={setIsGuaranteeOpen}
        order={guaranteeOrder}
      />
      <OrderFollowUpSheet
        open={isSuiviOpen}
        onOpenChange={(open) => {
          setIsSuiviOpen(open);
          if (!open) setSuiviOrder(null);
        }}
        order={suiviOrder}
      />
      <AmanaTrackingSheet
        open={isTrackingOpen}
        onOpenChange={(open) => {
          setIsTrackingOpen(open);
          if (!open) setTrackingOrder(null);
        }}
        order={trackingOrder}
        onOrderStatusPatched={(orderId, status) => {
          setTrackingOrder((prev: any) =>
            prev && Number(prev.id) === orderId ? { ...prev, status } : prev
          );
        }}
      />

      {isAdmin && (
        <DeleteConfirmDialog
          open={isDeleteDialogOpen}
          onOpenChange={setIsDeleteDialogOpen}
          onConfirm={handleConfirmDelete}
          title="Delete Order"
          description="Enter admin code to delete this order. This action cannot be undone."
          itemName={`Order #${deletingOrder?.id} - ${deletingOrder?.customerName}`}
          isPending={deleteOrderMutation.isPending}
        />
      )}

      {!isLivreur && (
        <DuplicateOrderDialog
          open={isDuplicateDialogOpen}
          onOpenChange={(open) => {
            setIsDuplicateDialogOpen(open);
            if (!open) setDuplicatingOrder(null);
          }}
          order={duplicatingOrder}
          onConfirm={handleConfirmDuplicate}
          isPending={duplicateOrderMutation.isPending}
        />
      )}

      {isSuivi && (
        <SuiviWhatsAppDialog
          open={isWhatsappOpen}
          onOpenChange={(open) => {
            setIsWhatsappOpen(open);
            if (!open) setWhatsappOrder(null);
          }}
          order={whatsappOrder}
        />
      )}

      <Dialog
        open={Boolean(barcodeValue)}
        onOpenChange={(open) => {
          if (!open) setBarcodeValue(null);
        }}
      >
        <DialogContent className="w-[96vw] max-w-[96vw] sm:w-[760px] sm:max-w-[760px]">
          <DialogHeader>
            <DialogTitle>Tracking barcode</DialogTitle>
          </DialogHeader>
          {barcodeValue && (
            <div className="space-y-3">
              <div className="bg-white rounded-md border p-6 w-full max-w-full overflow-x-auto">
                <div className="min-w-max flex justify-center">
                  <Barcode
                    value={barcodeValue}
                    format="CODE128"
                    displayValue
                    height={220}
                    width={3.5}
                    fontSize={24}
                    margin={0}
                  />
                </div>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="text-sm text-muted-foreground tabular-nums break-all">{barcodeValue}</div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => copyToClipboard(barcodeValue)}
                >
                  Copy
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <FloatingActionBar open={!isLivreur && selectedIds.size > 0}>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
          <Badge variant="secondary" className="tabular-nums">
            {selectedIds.size} selected
          </Badge>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => clearSelection()}
          >
            Clear selection
          </Button>
        </div>
        <div className="grid w-full grid-cols-1 gap-2 sm:w-auto sm:grid-cols-2 lg:grid-cols-4">
          <Button
            type="button"
            size="sm"
            onClick={handleBulkCopy}
            disabled={selectedOrders.length === 0}
          >
            <Copy className="h-4 w-4 mr-2" />
            Copy
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={handleBulkExcelAmana}
            disabled={selectedOrders.length === 0}
          >
            <FileSpreadsheet className="h-4 w-4 mr-2" />
            Excel Amana
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={handleBulkExcelSoftsleep}
            disabled={selectedOrders.length === 0}
          >
            <FileSpreadsheet className="h-4 w-4 mr-2" />
            Excel SoftSleep
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={handleBulkPdf}
            disabled={selectedOrders.length === 0}
          >
            <FileText className="h-4 w-4 mr-2" />
            PDF
          </Button>
        </div>
      </FloatingActionBar>
    </MainLayout>
  );
};

export default OrderManagement;

type OrderRowProps = {
  order: any;
  isAdmin: boolean;
  isLivreur: boolean;
  isSuivi: boolean;
  isSales?: boolean;
  isSelected: boolean;
  statusBusy?: boolean;
  onRowClick: (order: any) => void;
  onToggleSelected: (id: number) => void;
  onCopyPhone: (value: string) => void;
  onCopyTracking: (value: string) => void;
  onOpenBarcode: (value: string) => void;
  onPrintOrder: (order: any) => void;
  onOpenGuarantee: (order: any) => void;
  onOpenSuivi: (order: any) => void;
  onOpenAmanaTracking: (order: any) => void;
  onOpenWhatsApp: (order: any) => void;
  onNavigateAdvanced: (id: number) => void;
  onNavigateQuickEdit: (id: number) => void;
  onDuplicate: (order: any) => void;
  onDelete: (order: any) => void;
  onCopyOrderInfo: (order: any) => void;
  onQuickStatusChange: (args: {
    id: number;
    status: string;
    trackingCode?: string;
    reportedUntil?: string;
    reportReason?: string;
    assignedLivreurId?: number;
    restoreReason?: string;
  }) => void | Promise<void>;
};

const OrderMobileCard = memo(function OrderMobileCard({
  order,
  isAdmin,
  isLivreur,
  isSuivi,
  isSales = false,
  isSelected,
  statusBusy,
  onRowClick,
  onToggleSelected,
  onCopyPhone,
  onCopyTracking,
  onOpenBarcode,
  onPrintOrder,
  onOpenGuarantee,
  onOpenSuivi,
  onOpenAmanaTracking,
  onOpenWhatsApp,
  onNavigateAdvanced,
  onNavigateQuickEdit,
  onDuplicate,
  onDelete,
  onCopyOrderInfo,
  onQuickStatusChange,
}: OrderRowProps) {
  const orderItems = Array.isArray(order.items) ? order.items : [];

  return (
    <article
      className={`rounded-lg border bg-white p-3 shadow-sm ${
        isSelected ? "border-matles-300 bg-matles-50/40" : "border-gray-200"
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2">
          {!isLivreur && (
            <Checkbox
              checked={isSelected}
              onCheckedChange={() => onToggleSelected(Number(order.id))}
              aria-label={`Select order ${order.id}`}
              className="mt-1 shrink-0"
            />
          )}
          <button
            type="button"
            onClick={() => onRowClick(order)}
            className="min-w-0 text-left"
          >
            <span className="block font-semibold tabular-nums text-matles-700">
              #{order.id}
            </span>
            <span className="block truncate font-medium text-gray-900">
              {order.customerName || "Unknown customer"}
            </span>
          </button>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 border-y border-gray-100 py-3 text-sm">
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground">Phone</p>
          {order.phone ? (
            <button
              type="button"
              onClick={() => onCopyPhone(String(order.phone).trim())}
              className="max-w-full truncate text-left tabular-nums text-matles-600 hover:underline"
            >
              {order.phone}
            </button>
          ) : (
            <p className="text-gray-700">—</p>
          )}
        </div>
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground">Date</p>
          <p className="truncate text-gray-700">
            {format(new Date(order.createdAt), "dd MMM yyyy · HH:mm")}
          </p>
        </div>
        <div className="col-span-2 min-w-0">
          <p className="text-xs text-muted-foreground">City</p>
          <p className="truncate text-sm font-medium text-gray-800">
            {order.deliveryService?.name || "—"}
          </p>
          <p className="truncate text-gray-700">{order.city || "—"}</p>
        </div>
      </div>

      <div className="mt-3 flex items-start justify-between gap-3">
        <span className="text-xs text-muted-foreground">Status</span>
        <div className="min-w-0" onClick={(e) => e.stopPropagation()}>
          <OrderQuickStatusControl
            order={order}
            isAdmin={isAdmin}
            isSuivi={isSuivi}
            isLivreur={isLivreur}
            isSales={isSales}
            disabled={statusBusy}
            onConfirmStatus={onQuickStatusChange}
          />
        </div>
      </div>
      <ReportedUntilChip order={order} showReason className="mt-1 text-right" />
      {order.status === "DELIVERED" && order.deliveredBy?.name && (
        <p className="mt-0.5 truncate text-right text-[10px] text-emerald-700">
          par {order.deliveredBy.name}
        </p>
      )}

      <div className="mt-3 space-y-2 rounded-md bg-gray-50 px-2.5 py-2">
        <p className="text-xs text-muted-foreground">Product</p>
        {orderItems.length > 0 ? (
          orderItems.map((item: any, index: number) => (
            <div key={`${item.variantId ?? "item"}-${index}`} className="min-w-0">
              <p className="truncate text-sm font-medium text-gray-900">
                {getProductName(item)}
              </p>
              <p className="truncate text-xs text-muted-foreground">
                {formatVariantDetails(item)}
                {Number(item.quantity) > 1 ? ` · Qty ${item.quantity}` : ""}
              </p>
            </div>
          ))
        ) : (
          <p className="text-sm text-gray-700">—</p>
        )}
      </div>

      {typeof order.note === "string" && order.note.trim() && (
        <div
          className="mt-3 flex min-w-0 items-center gap-1 rounded-md bg-amber-50 px-2 py-1.5 text-xs leading-snug text-amber-950 ring-1 ring-inset ring-amber-200/70"
          title={order.note.trim()}
        >
          <MessageSquare className="h-3 w-3 shrink-0 text-amber-600" aria-hidden />
          <span className="truncate">{order.note.trim()}</span>
        </div>
      )}

      {order.trackingCode && (
        <div className="mt-3 flex min-w-0 items-center justify-between gap-2 rounded-md bg-gray-50 px-2 py-1.5">
          <button
            type="button"
            onClick={() => onCopyTracking(order.trackingCode)}
            className="min-w-0 truncate text-left text-xs tabular-nums text-muted-foreground hover:text-foreground"
            title={order.trackingCode}
          >
            Tracking: {order.trackingCode}
          </button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-7 w-7 shrink-0"
            onClick={() => onOpenBarcode(order.trackingCode)}
            aria-label="Generate barcode"
            title="Generate barcode"
          >
            <BarcodeIcon className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}

      <div className="mt-3 flex items-center justify-between gap-3">
        <div>
          <p className="text-xs text-muted-foreground">Total</p>
          <p className="font-semibold tabular-nums text-gray-900">
            {formatPrice(order.totalAmount)}{" "}
            <span className="text-xs font-normal text-muted-foreground">MAD</span>
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-muted-foreground hover:text-foreground"
            aria-label="Print order ticket"
            title="Print order ticket"
            onClick={() => onPrintOrder(order)}
          >
            <Printer className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-muted-foreground hover:text-foreground"
            aria-label="Open guarantee document"
            title="Open guarantee document"
            onClick={() => onOpenGuarantee(order)}
          >
            <BadgeCheck className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-muted-foreground hover:text-foreground"
            aria-label="Suivi"
            title="Suivi"
            onClick={() => onOpenSuivi(order)}
          >
            <History className="h-4 w-4" />
          </Button>
          {SHOW_AMANA_TRACKING && canTrackAmanaOrder(order) && (
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-muted-foreground hover:text-foreground"
              aria-label="Track shipment"
              title="Track shipment"
              onClick={() => onOpenAmanaTracking(order)}
            >
              <Truck className="h-4 w-4" />
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Order actions">
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => onRowClick(order)}>
                <Eye className="mr-2 h-4 w-4" />
                View
              </DropdownMenuItem>
              {!isLivreur && (
                <DropdownMenuItem onClick={() => onCopyOrderInfo(order)}>
                  <Copy className="mr-2 h-4 w-4" />
                  Copy order info
                </DropdownMenuItem>
              )}
              {!isLivreur && (
                <DropdownMenuItem onClick={() => onDuplicate(order)}>
                  <CopyPlus className="mr-2 h-4 w-4" />
                  Duplicate order
                </DropdownMenuItem>
              )}
              {isSuivi && (
                <DropdownMenuItem onClick={() => onOpenWhatsApp(order)}>
                  <MessageCircle className="mr-2 h-4 w-4 text-[#25D366]" />
                  WhatsApp client
                </DropdownMenuItem>
              )}
              {(isSales || isAdmin || isSuivi) && (
                <DropdownMenuItem onClick={() => onNavigateQuickEdit(Number(order.id))}>
                  <Pencil className="mr-2 h-4 w-4" />
                  Quick edit
                </DropdownMenuItem>
              )}
              {isAdmin && (
                <>
                  <DropdownMenuItem onClick={() => onNavigateAdvanced(Number(order.id))}>
                    <Pencil className="mr-2 h-4 w-4" />
                    Advanced edit
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => onDelete(order)}
                    className="text-red-600 focus:text-red-600"
                  >
                    <Trash2 className="mr-2 h-4 w-4" />
                    Delete
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </article>
  );
});

const OrderRow = memo(function OrderRow({
  order,
  isAdmin,
  isLivreur,
  isSuivi,
  isSales = false,
  isSelected,
  statusBusy,
  onRowClick,
  onToggleSelected,
  onCopyPhone,
  onCopyTracking,
  onOpenBarcode,
  onPrintOrder,
  onOpenGuarantee,
  onOpenSuivi,
  onOpenAmanaTracking,
  onOpenWhatsApp,
  onNavigateAdvanced,
  onNavigateQuickEdit,
  onDuplicate,
  onDelete,
  onCopyOrderInfo,
  onQuickStatusChange,
}: OrderRowProps) {
  return (
    <TableRow
      onClick={() => onRowClick(order)}
      className={`group cursor-pointer border-b border-slate-100 transition-colors even:bg-slate-50/30 hover:bg-matles-50/35 ${
        isSelected ? "bg-matles-50/70 hover:bg-matles-50/70" : ""
      }`}
      data-selected={isSelected ? "true" : "false"}
    >
      <TableCell className="w-10 px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
        {!isLivreur && (
          <div className="flex items-center justify-center">
            <Checkbox checked={isSelected} onCheckedChange={() => onToggleSelected(Number(order.id))} aria-label="Select row" />
          </div>
        )}
      </TableCell>
      <TableCell className="px-3 py-2.5">
        <span className="font-semibold tabular-nums text-matles-700">#{order.id}</span>
      </TableCell>
      <TableCell className="px-3 py-2.5">
        <div className="min-w-0 max-w-[220px]">
          <span className="block truncate font-medium text-gray-900">{order.customerName}</span>
          {order.phone ? (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onCopyPhone(String(order.phone).trim());
              }}
              className="mt-0.5 block max-w-full truncate text-left text-sm tabular-nums text-matles-600 hover:underline"
            >
              {order.phone}
            </button>
          ) : (
            <span className="mt-0.5 block text-sm text-muted-foreground">—</span>
          )}
          {typeof order.note === "string" && order.note.trim() && (
            <div
              className="mt-1 flex items-center gap-1 rounded-md bg-amber-50 px-1.5 py-0.5 text-[11px] leading-snug text-amber-950 ring-1 ring-inset ring-amber-200/70"
              title={order.note.trim()}
            >
              <MessageSquare className="h-3 w-3 shrink-0 text-amber-600" aria-hidden />
              <span className="truncate">{order.note.trim()}</span>
            </div>
          )}
        </div>
      </TableCell>
      <TableCell className="px-3 py-2.5">
        <div className="flex flex-col gap-0.5">
          <span className="max-w-[180px] truncate text-sm font-medium text-gray-800">
            {order.deliveryService?.name || "—"}
          </span>
          <span className="max-w-[180px] truncate text-sm text-gray-700">
            {order.city || "—"}
          </span>
          {order.trackingCode && (
            <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                onClick={() => onCopyTracking(order.trackingCode)}
                className="max-w-[120px] truncate text-xs tabular-nums text-muted-foreground hover:text-foreground"
                title={order.trackingCode}
              >
                {order.trackingCode}
              </button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-6 w-6 shrink-0"
                onClick={() => onOpenBarcode(order.trackingCode)}
                aria-label="Generate barcode"
                title="Generate barcode"
              >
                <BarcodeIcon className="h-3.5 w-3.5" />
              </Button>
            </div>
          )}
        </div>
      </TableCell>
      <TableCell className="px-3 py-2.5 align-top" onClick={(e) => e.stopPropagation()}>
        <div className="flex flex-col items-start gap-0.5">
          <OrderQuickStatusControl
            order={order}
            isAdmin={isAdmin}
            isSuivi={isSuivi}
            isLivreur={isLivreur}
            isSales={isSales}
            disabled={statusBusy}
            onConfirmStatus={onQuickStatusChange}
          />
          <ReportedUntilChip order={order} />
          {order.status === "IN_PROCESS" && order.inProcessAt && (
            <span className="text-[10px] leading-tight text-muted-foreground" title="In process at">
              IP {format(new Date(order.inProcessAt), "dd/MM HH:mm")}
            </span>
          )}
          {order.status === "EXPEDIE" && order.expedieAt && (
            <span className="text-[10px] leading-tight text-muted-foreground" title="Expédié at">
              {format(new Date(order.expedieAt), "dd/MM HH:mm")}
            </span>
          )}
          {order.status === "DELIVERED" && (
            <span className="max-w-[140px] truncate text-[10px] leading-tight text-emerald-700">
              {order.deliveredBy?.name ? `par ${order.deliveredBy.name}` : null}
              {order.deliveredAt
                ? ` · ${format(new Date(order.deliveredAt), "dd/MM HH:mm")}`
                : null}
            </span>
          )}
        </div>
      </TableCell>
      <TableCell className="whitespace-nowrap px-3 py-2.5 text-sm text-muted-foreground">
        {format(new Date(order.createdAt), "dd MMM yyyy · HH:mm")}
      </TableCell>
      <TableCell className="px-3 py-2.5 text-right">
        <span className="font-semibold tabular-nums text-gray-900">
          {formatPrice(order.totalAmount)}
        </span>
        <span className="ml-1 text-xs text-muted-foreground">MAD</span>
      </TableCell>
      <TableCell className="px-3 py-2.5">
        <div className="min-w-[180px] max-w-[240px] space-y-1">
          {Array.isArray(order.items) && order.items.length > 0 ? (
            order.items.map((item: any, index: number) => (
              <div key={`${item.variantId ?? "item"}-${index}`} className="min-w-0">
                <p className="truncate text-sm font-medium text-gray-900">
                  {getProductName(item)}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {formatVariantDetails(item)}
                  {Number(item.quantity) > 1 ? ` · Qty ${item.quantity}` : ""}
                </p>
              </div>
            ))
          ) : (
            <span className="text-sm text-muted-foreground">—</span>
          )}
        </div>
      </TableCell>
      <TableCell className="px-3 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-end gap-0.5">
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 text-muted-foreground hover:text-foreground"
            aria-label="Print order ticket"
            title="Print order ticket"
            onClick={() => onPrintOrder(order)}
          >
            <Printer className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 text-muted-foreground hover:text-foreground"
            aria-label="Open guarantee document"
            title="Open guarantee document"
            onClick={() => onOpenGuarantee(order)}
          >
            <BadgeCheck className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 text-muted-foreground hover:text-foreground"
            aria-label="Suivi"
            title="Suivi"
            onClick={() => onOpenSuivi(order)}
          >
            <History className="h-3.5 w-3.5" />
          </Button>
          {SHOW_AMANA_TRACKING && canTrackAmanaOrder(order) && (
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-muted-foreground hover:text-foreground"
              aria-label="Track shipment"
              title="Track shipment"
              onClick={() => onOpenAmanaTracking(order)}
            >
              <Truck className="h-3.5 w-3.5" />
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="h-7 w-7" aria-label="Order actions">
                <MoreHorizontal className="h-3.5 w-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => onRowClick(order)}>
                <Eye className="mr-2 h-4 w-4" />
                View
              </DropdownMenuItem>
              {!isLivreur && (
                <DropdownMenuItem onClick={() => onCopyOrderInfo(order)}>
                  <Copy className="mr-2 h-4 w-4" />
                  Copy order info
                </DropdownMenuItem>
              )}
              {!isLivreur && (
                <DropdownMenuItem onClick={() => onDuplicate(order)}>
                  <CopyPlus className="mr-2 h-4 w-4" />
                  Duplicate order
                </DropdownMenuItem>
              )}
              {isSuivi && (
                <DropdownMenuItem onClick={() => onOpenWhatsApp(order)}>
                  <MessageCircle className="mr-2 h-4 w-4 text-[#25D366]" />
                  WhatsApp client
                </DropdownMenuItem>
              )}
              {(isSales || isAdmin || isSuivi) && (
                <DropdownMenuItem onClick={() => onNavigateQuickEdit(Number(order.id))}>
                  <Pencil className="mr-2 h-4 w-4" />
                  Quick edit
                </DropdownMenuItem>
              )}
              {isAdmin && (
                <>
                  <DropdownMenuItem onClick={() => onNavigateAdvanced(Number(order.id))}>
                    <Pencil className="mr-2 h-4 w-4" />
                    Advanced edit
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => onDelete(order)}
                    className="text-red-600 focus:text-red-600"
                  >
                    <Trash2 className="mr-2 h-4 w-4" />
                    Delete
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </TableCell>
    </TableRow>
  );
});

