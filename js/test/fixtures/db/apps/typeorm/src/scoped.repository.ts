import { ObjectLiteral, Repository } from 'typeorm';

// The application's own repository around TypeORM's, scoped to one blog.
export class ScopedRepository<T extends ObjectLiteral> {
  constructor(private readonly inner: Repository<T>, private readonly blog: string) {}

  async insertAndReturnOne(values: Partial<T>): Promise<T> {
    const result = await this.inner.insert({ ...values, blog: this.blog } as never);
    return result.generatedMaps[0] as T;
  }

  async delete(criteria: object) {
    return this.inner.delete(criteria as never);
  }
}
