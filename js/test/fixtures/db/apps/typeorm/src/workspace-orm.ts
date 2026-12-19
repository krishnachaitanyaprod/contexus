// An ORM of the application's own: tables are made per workspace when the app runs, asked for by name.
export class MemberEntity {
  id: number;
  name: string;
}

export class WorkspaceRepository<T> {
  constructor(private readonly name: string) {}
  async findOne(where: Partial<T>): Promise<T | null> { return null; }
  async delete(where: Partial<T>): Promise<void> {}
}

export class WorkspaceOrmManager {
  getRepositoryForWorkspace<T>(name: string): WorkspaceRepository<T> {
    return new WorkspaceRepository<T>(name);
  }
}
