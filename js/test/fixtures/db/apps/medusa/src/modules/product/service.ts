import type { IProductService } from "./types"

interface Logs { createArchiveLogs(rows: { product_id: string }[]): Promise<void> }

export default class ProductModuleService implements IProductService {
  constructor(private readonly logs: Logs) {}

  async softDeleteProducts(ids: string[]): Promise<void> { void ids }
  async restoreProducts(ids: string[]): Promise<void> { void ids }

  async archive(id: string): Promise<void> {
    await this.logs.createArchiveLogs([{ product_id: id }])
  }
}
