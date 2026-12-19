import { createStep, createWorkflow, StepResponse } from "@medusajs/framework/workflows-sdk"
import { emitEventStep } from "@medusajs/core-flows"

export const ProductEvents = { DELETED: "product.deleted" } as const
import type { IProductService } from "../modules/product/types"

// The first function does the work; the second undoes it when a later step fails.
export const deleteProductsStep = createStep(
  "delete-products",
  async (ids: string[], { container }) => {
    const service = container.resolve<IProductService>("product")
    await service.softDeleteProducts(ids)
    await service.archive(ids[0])
    return new StepResponse(undefined, ids)
  },
  async (ids: string[], { container }) => {
    const service = container.resolve<IProductService>("product")
    await service.restoreProducts(ids)
  }
)

export const deleteProductsWorkflow = createWorkflow("delete-products", (input: { ids: string[] }) => {
  deleteProductsStep(input.ids)
  emitEventStep({ eventName: ProductEvents.DELETED, data: input.ids.map(id => ({ id })) })
  return input
})
