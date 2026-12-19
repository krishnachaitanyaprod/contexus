import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"

export default async function productDeletedHandler({ event }: SubscriberArgs<{ id: string }>) {
  return event.data.id
}

export const config: SubscriberConfig = {
  event: "product.deleted",
}
