import { describe, expect, it } from "vitest";
import { suiviWhatsAppTemplateForAmanaStatus } from "@/utils/suiviWhatsAppTemplates";

describe("suiviWhatsAppTemplateForAmanaStatus", () => {
  it("picks the post-office message when the parcel must be picked up", () => {
    expect(suiviWhatsAppTemplateForAmanaStatus("A_RECUPERER")).toBe("postOffice");
  });

  it("picks home delivery when the postman left with the parcel", () => {
    expect(suiviWhatsAppTemplateForAmanaStatus("SORTI_PAR_FACTEUR")).toBe("homeToday");
  });

  it("picks the delay apology for late parcels", () => {
    expect(suiviWhatsAppTemplateForAmanaStatus("ENVOI_EN_RETARD")).toBe("delayApology");
    expect(suiviWhatsAppTemplateForAmanaStatus("RETARD_ARRIVE_DESTINATION")).toBe("delayApology");
  });

  it("picks shipping for parcels on their way", () => {
    expect(suiviWhatsAppTemplateForAmanaStatus("SORTI_A_DESTINATION")).toBe("shipping");
    expect(suiviWhatsAppTemplateForAmanaStatus("ENVOI_ARRIVE")).toBe("shipping");
  });

  it("falls back to confirm when untracked or unknown", () => {
    expect(suiviWhatsAppTemplateForAmanaStatus(null)).toBe("confirm");
    expect(suiviWhatsAppTemplateForAmanaStatus("LIVREE")).toBe("confirm");
  });
});
