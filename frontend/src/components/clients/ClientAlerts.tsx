export interface ClientAlertsProps {
  customerId: string | null | undefined;
  /** The services to check patch tests for; without any, the allergy and health notes only. */
  serviceIds?: string[];
  /** The appointment's date, `YYYY-MM-DD`; today when left out. */
  date?: string;
}

/** Allergy and patch test warnings of a client (docs/design/repeat-visits.md 1). Shows nothing until it is built. */
export function ClientAlerts(props: ClientAlertsProps) {
  void props;
  return null;
}
