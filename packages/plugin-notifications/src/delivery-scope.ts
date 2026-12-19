export const NOTIFICATION_DELIVERY_SCOPES = ["both", "admin_only", "recipient_only"] as const;

export type NotificationDeliveryScope = (typeof NOTIFICATION_DELIVERY_SCOPES)[number];

export function isValidDeliveryScope(value: unknown): value is NotificationDeliveryScope {
  return value === "both" || value === "admin_only" || value === "recipient_only";
}

export function resolveDeliveryScope(
  config: Record<string, unknown> | undefined,
): NotificationDeliveryScope {
  const raw = config?.deliveryScope;
  return isValidDeliveryScope(raw) ? raw : "both";
}
