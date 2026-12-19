// The admin screens send requests through a client whose options are the standard ones, under another name.
type FetchArgs = Omit<RequestInit, "body"> & { query?: Record<string, string> }

export class Client {
  fetch(input: string, init?: FetchArgs): Promise<unknown> {
    return globalThis.fetch(`http://localhost:9000${input}`, init as RequestInit).then(r => r.json())
  }
}

export class Products {
  constructor(private readonly client: Client) {}

  delete(id: string) {
    return this.client.fetch(`/admin/products/${id}`, { method: "DELETE" })
  }
}

export const sdk = { products: new Products(new Client()) }

export function useDeleteProduct(id: string) {
  return () => sdk.products.delete(id)
}

export function ProductPage() {
  return useDeleteProduct("prod_1")
}
