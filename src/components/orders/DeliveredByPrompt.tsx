import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Label } from "@/components/ui/label";

export interface DeliveredByChoice {
  id: number;
  name: string;
}

interface PendingRequest {
  orderId: number;
  livreurs: DeliveredByChoice[];
  resolve: (userId: number | null) => void;
}

let openPrompt: ((request: PendingRequest) => void) | null = null;

/**
 * Ask which livreur delivered an order. Resolves with the chosen user id,
 * or null when the dialog is dismissed.
 */
export function requestDeliveredBy(
  orderId: number,
  livreurs: DeliveredByChoice[]
): Promise<number | null> {
  return new Promise((resolve) => {
    if (!openPrompt) {
      resolve(null);
      return;
    }
    openPrompt({ orderId, livreurs, resolve });
  });
}

export function DeliveredByPrompt() {
  const [request, setRequest] = useState<PendingRequest | null>(null);
  const [selected, setSelected] = useState<string>("");

  useEffect(() => {
    openPrompt = (next) => {
      setSelected("");
      setRequest(next);
    };
    return () => {
      openPrompt = null;
    };
  }, []);

  const close = (value: number | null) => {
    request?.resolve(value);
    setRequest(null);
  };

  return (
    <Dialog open={Boolean(request)} onOpenChange={(open) => !open && close(null)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Qui a livré la commande #{request?.orderId} ?</DialogTitle>
          <DialogDescription>
            Ce service de livraison a plusieurs livreurs. Choisissez celui qui a livré cette commande.
          </DialogDescription>
        </DialogHeader>

        <RadioGroup value={selected} onValueChange={setSelected} className="gap-2 py-2">
          {request?.livreurs.map((livreur) => (
            <Label
              key={livreur.id}
              htmlFor={`delivered-by-${livreur.id}`}
              className="flex cursor-pointer items-center gap-3 rounded-md border p-3 font-normal hover:bg-muted/50"
            >
              <RadioGroupItem id={`delivered-by-${livreur.id}`} value={String(livreur.id)} />
              {livreur.name}
            </Label>
          ))}
        </RadioGroup>

        <DialogFooter>
          <Button variant="outline" onClick={() => close(null)}>
            Annuler
          </Button>
          <Button disabled={!selected} onClick={() => close(Number(selected))}>
            Confirmer
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
