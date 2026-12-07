import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AmanaManagementOrderRow } from "@/hooks/useApi";
import { AmanaParcelStatusDialog } from "@/components/amana/AmanaParcelStatusDialog";
import { AmanaParcelCard } from "@/components/amana/AmanaParcelCard";

const statuses = [
  { code: "SORTI_A_DESTINATION", label: "Envoi sorti à destination", color: "blue" },
  { code: "ENVOI_ARRIVE", label: "Envoi arrivé", color: "purple" },
];

const baseOrder: AmanaManagementOrderRow = {
  id: 42,
  customerName: "Client 42",
  phone: "0611111111",
  city: "Rabat",
  address: "Rue 1",
  trackingCode: "QD000042MA",
  createdAt: "2026-11-10T10:00:00.000Z",
  inProcessAt: "2026-11-11T10:00:00.000Z",
  orderStatus: "IN_PROCESS",
  deliveryService: null,
  amanaTracking: null,
};

const trackedOrder: AmanaManagementOrderRow = {
  ...baseOrder,
  amanaTracking: {
    id: 1,
    status: statuses[1],
    initialStatusAt: "2026-11-11T10:00:00.000Z",
    lastStatusAt: "2026-11-12T10:00:00.000Z",
  },
};

function renderDialog(order: AmanaManagementOrderRow, canMutate = true) {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  render(
    <AmanaParcelStatusDialog
      open
      onOpenChange={vi.fn()}
      order={order}
      statuses={statuses}
      canMutate={canMutate}
      isSaving={false}
      onSubmit={onSubmit}
    />
  );
  return { onSubmit };
}

describe("AmanaParcelStatusDialog initialization mode", () => {
  it("lets an uninitialized order be initialized with a status and note", async () => {
    const user = userEvent.setup();
    const { onSubmit } = renderDialog(baseOrder);

    expect(screen.getByText("Initialiser le suivi Amana")).toBeInTheDocument();
    expect(screen.getByLabelText("Statut initial")).not.toBeDisabled();
    expect(screen.getByLabelText("Statut initial")).toHaveTextContent("Envoi sorti à destination");

    await user.type(screen.getByLabelText("Note (optionnelle)"), "Colis déposé");
    await user.click(screen.getByRole("button", { name: "Initialiser" }));

    expect(onSubmit).toHaveBeenCalledWith({
      orderId: 42,
      status: "SORTI_A_DESTINATION",
      note: "Colis déposé",
    });
  });

  it("keeps the regular update mode for tracked orders", () => {
    renderDialog(trackedOrder);
    expect(screen.getByText("Statut Amana")).toBeInTheDocument();
    expect(screen.getByLabelText("Nouveau statut")).toHaveTextContent("Envoi arrivé");
    expect(screen.getByRole("button", { name: "Confirmer" })).toBeEnabled();
  });

  it("stays read-only for roles that cannot mutate", () => {
    renderDialog(baseOrder, false);
    expect(screen.getByLabelText("Statut initial")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Initialiser" })).toBeDisabled();
  });
});

describe("AmanaParcelCard initialization action", () => {
  function renderCard(order: AmanaManagementOrderRow, canMutateStatus = true) {
    const onUpdateStatus = vi.fn();
    render(
      <TooltipProvider>
        <AmanaParcelCard
          order={order}
          statusCatalog={statuses}
          canMutateStatus={canMutateStatus}
          onViewDetails={vi.fn()}
          onViewHistory={vi.fn()}
          onOpenSuivi={vi.fn()}
          onUpdateStatus={onUpdateStatus}
          onOpenBarcode={vi.fn()}
          onCopyTracking={vi.fn()}
        />
      </TooltipProvider>
    );
    return { onUpdateStatus };
  }

  it("shows an enabled 'Initialiser le suivi' button on uninitialized cards", async () => {
    const user = userEvent.setup();
    const { onUpdateStatus } = renderCard(baseOrder);
    const button = screen.getByRole("button", { name: /Initialiser le suivi/ });
    expect(button).toBeEnabled();
    expect(screen.getByRole("button", { name: /Historique/ })).toBeDisabled();
    await user.click(button);
    expect(onUpdateStatus).toHaveBeenCalledTimes(1);
  });

  it("shows 'Modifier' for tracked cards", () => {
    renderCard(trackedOrder);
    expect(screen.getByRole("button", { name: /^Modifier$/ })).toBeEnabled();
  });

  it("hides the initialize action when the user cannot mutate", () => {
    renderCard(baseOrder, false);
    expect(screen.queryByRole("button", { name: /Initialiser le suivi/ })).not.toBeInTheDocument();
  });
});

describe("AmanaParcelCard details", () => {
  function renderCard(order: AmanaManagementOrderRow) {
    render(
      <TooltipProvider>
        <AmanaParcelCard
          order={order}
          statusCatalog={statuses}
          canMutateStatus
          onViewDetails={vi.fn()}
          onViewHistory={vi.fn()}
          onOpenSuivi={vi.fn()}
          onUpdateStatus={vi.fn()}
          onOpenBarcode={vi.fn()}
          onCopyTracking={vi.fn()}
        />
      </TooltipProvider>
    );
  }

  it("shows the amount Amana must collect", () => {
    renderCard({ ...trackedOrder, totalAmount: "1290.00" });
    expect(screen.getByLabelText(/À encaisser : 1\s290 MAD/)).toBeInTheDocument();
  });

  it("shows the last note with its author and status", () => {
    renderCard({
      ...trackedOrder,
      amanaTracking: {
        ...trackedOrder.amanaTracking!,
        lastNote: {
          note: "Client ne répond pas",
          changedAt: "2026-11-12T10:00:00.000Z",
          status: statuses[1],
          changedByName: "Sara",
        },
      },
    });
    const note = screen.getByLabelText("Dernière note");
    expect(note).toHaveTextContent("Client ne répond pas");
    expect(note).toHaveTextContent(/Sara · .* · Envoi arrivé/);
  });

  it("replaces the transit meter by the pickup countdown at the post office", () => {
    renderCard({
      ...trackedOrder,
      amanaTracking: {
        ...trackedOrder.amanaTracking!,
        status: { code: "A_RECUPERER", label: "Envoi à récupérer", color: "orange" },
        lastStatusAt: new Date().toISOString(),
      },
    });
    expect(screen.getByRole("meter", { name: "Jours à la poste avant retour" })).toBeInTheDocument();
    expect(
      screen.queryByRole("meter", { name: "Jours depuis le départ Amana" })
    ).not.toBeInTheDocument();
  });
});

describe("AmanaParcelCard WhatsApp action", () => {
  function renderCard(order: AmanaManagementOrderRow, onOpenWhatsApp?: () => void) {
    render(
      <TooltipProvider>
        <AmanaParcelCard
          order={order}
          statusCatalog={statuses}
          canMutateStatus
          onViewDetails={vi.fn()}
          onViewHistory={vi.fn()}
          onOpenSuivi={vi.fn()}
          onUpdateStatus={vi.fn()}
          onOpenBarcode={vi.fn()}
          onCopyTracking={vi.fn()}
          onOpenWhatsApp={onOpenWhatsApp}
        />
      </TooltipProvider>
    );
  }

  it("opens WhatsApp for the client", async () => {
    const user = userEvent.setup();
    const onOpenWhatsApp = vi.fn();
    renderCard(trackedOrder, onOpenWhatsApp);
    await user.click(screen.getByRole("button", { name: "WhatsApp client" }));
    expect(onOpenWhatsApp).toHaveBeenCalledTimes(1);
  });

  it("is disabled without a phone number", () => {
    renderCard({ ...trackedOrder, phone: "" }, vi.fn());
    expect(screen.getByRole("button", { name: "WhatsApp client" })).toBeDisabled();
  });

  it("is hidden when no handler is given", () => {
    renderCard(trackedOrder);
    expect(screen.queryByRole("button", { name: "WhatsApp client" })).not.toBeInTheDocument();
  });
});

describe("AmanaParcelCard mark delivered action", () => {
  const livreeOrder: AmanaManagementOrderRow = {
    ...trackedOrder,
    amanaTracking: {
      ...trackedOrder.amanaTracking!,
      status: { code: "LIVREE", label: "Livrée", color: "green" },
    },
  };

  function renderCard(order: AmanaManagementOrderRow, canMutateStatus = true) {
    const onMarkDelivered = vi.fn();
    render(
      <TooltipProvider>
        <AmanaParcelCard
          order={order}
          statusCatalog={statuses}
          canMutateStatus={canMutateStatus}
          onViewDetails={vi.fn()}
          onViewHistory={vi.fn()}
          onOpenSuivi={vi.fn()}
          onUpdateStatus={vi.fn()}
          onOpenBarcode={vi.fn()}
          onCopyTracking={vi.fn()}
          onMarkDelivered={onMarkDelivered}
        />
      </TooltipProvider>
    );
    return { onMarkDelivered };
  }

  it("shows 'Marquer livrée' when Amana says Livrée and the order is still IN_PROCESS", async () => {
    const user = userEvent.setup();
    const { onMarkDelivered } = renderCard(livreeOrder);
    await user.click(screen.getByRole("button", { name: /Marquer livrée/ }));
    expect(onMarkDelivered).toHaveBeenCalledTimes(1);
  });

  it("hides it for other Amana statuses", () => {
    renderCard(trackedOrder);
    expect(screen.queryByRole("button", { name: /Marquer livrée/ })).not.toBeInTheDocument();
  });

  it("hides it when the order is no longer IN_PROCESS", () => {
    renderCard({ ...livreeOrder, orderStatus: "DELIVERED" });
    expect(screen.queryByRole("button", { name: /Marquer livrée/ })).not.toBeInTheDocument();
  });

  it("hides it for roles that cannot mutate", () => {
    renderCard(livreeOrder, false);
    expect(screen.queryByRole("button", { name: /Marquer livrée/ })).not.toBeInTheDocument();
  });
});
