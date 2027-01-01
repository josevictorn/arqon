import { z } from "zod";

/**
 * The fields this integration reads from Asaas, and no others: a new field or
 * enum value of the provider does not break the parsing.
 */

const day = z.iso.date();
/** `2024-06-12 16:45:03`, with no time zone. */
const dateTime = z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u);

export const asaasCheckoutSchema = z.object({
  id: z.string().min(1),
  link: z.url(),
});

export const asaasSubscriptionSchema = z.object({
  cycle: z.string(),
  deleted: z.boolean().nullish(),
  externalReference: z.string().nullish(),
  id: z.string().min(1),
  nextDueDate: day.nullish(),
  status: z.string(),
  value: z.number(),
});

export const asaasPaymentListSchema = z.object({
  data: z.array(
    z.object({
      deleted: z.boolean().nullish(),
      dueDate: day,
      externalReference: z.string().nullish(),
      id: z.string().min(1),
      status: z.string(),
    })
  ),
});

export const asaasDeletedSchema = z.object({ deleted: z.literal(true) });

export const asaasErrorSchema = z.object({
  errors: z.array(z.object({ code: z.string() })),
});

export const asaasEventSchema = z.object({
  dateCreated: dateTime,
  event: z.string().min(1),
  id: z.string().min(1),
});

export const asaasPaymentEventSchema = z.object({
  payment: z.object({
    customer: z.string().min(1),
    dueDate: day,
    externalReference: z.string().nullish(),
    id: z.string().min(1),
    invoiceUrl: z.string().nullish(),
    subscription: z.string().nullish(),
    value: z.number(),
  }),
});

export const asaasSubscriptionEventSchema = z.object({
  subscription: z.object({
    customer: z.string().min(1),
    externalReference: z.string().nullish(),
    id: z.string().min(1),
  }),
});

export type AsaasCheckout = z.infer<typeof asaasCheckoutSchema>;
export type AsaasSubscription = z.infer<typeof asaasSubscriptionSchema>;
export type AsaasPayment = z.infer<
  typeof asaasPaymentListSchema
>["data"][number];
export type AsaasEvent = z.infer<typeof asaasEventSchema>;
