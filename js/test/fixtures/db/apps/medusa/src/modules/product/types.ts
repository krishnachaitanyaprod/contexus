export interface IProductService {
  softDeleteProducts(ids: string[]): Promise<void>
  restoreProducts(ids: string[]): Promise<void>
  archive(id: string): Promise<void>
}
