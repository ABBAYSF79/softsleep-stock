export type SuiviWhatsAppTemplateId =
  | "confirm"
  | "shipping"
  | "postOffice"
  | "homeToday"
  | "delayApology";

/** Best starting WhatsApp template for an Amana parcel status (still switchable in the dialog). */
export function suiviWhatsAppTemplateForAmanaStatus(
  code?: string | null
): SuiviWhatsAppTemplateId {
  switch (code) {
    case "A_RECUPERER":
      return "postOffice";
    case "SORTI_PAR_FACTEUR":
      return "homeToday";
    case "ENVOI_EN_RETARD":
    case "RETARD_ARRIVE_DESTINATION":
      return "delayApology";
    case "SORTI_A_DESTINATION":
    case "ENVOI_ARRIVE":
    case "PRIS_EN_CHARGE":
    case "RETARD_RESOLU":
      return "shipping";
    default:
      return "confirm";
  }
}
