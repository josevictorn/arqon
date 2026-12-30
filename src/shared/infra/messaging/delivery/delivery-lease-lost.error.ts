/**
 * The delivery is no longer held by this claim: its lease expired and another
 * worker took it (or finished it). Thrown inside the handler's transaction so
 * that it rolls back; it is not a failure of the delivery. Not a `DomainError`
 * (ADR-0026).
 */
export class DeliveryLeaseLostError extends Error {
  readonly deliveryId: string;

  constructor(deliveryId: string, attempts: number) {
    super(`Lease of delivery ${deliveryId} (attempt ${attempts}) was lost.`);
    this.name = "DeliveryLeaseLostError";
    this.deliveryId = deliveryId;
  }
}
