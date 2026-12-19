import { Model, AfterDestroy, AfterUpdate } from 'sequelize-typescript';

interface HookContext { event?: { publish?: boolean; name?: string } }

// The hooks of a base class run for every model that extends it.
export abstract class BaseModel extends Model {
  // The first part of the events a model records: its table when not set.
  static eventNamespace: string | undefined;

  @AfterDestroy
  static async recordDelete(model: BaseModel, context: HookContext) {
    await this.insertEvent('delete', model, context);
  }

  @AfterUpdate
  static async recordUpdate(model: BaseModel, context: HookContext) {
    await this.insertEvent('update', model, context);
  }

  // An event only for a change that asks for one; the change can name it.
  protected static async insertEvent(name: string, model: BaseModel, context: HookContext) {
    const namespace = this.eventNamespace ?? this.tableName;
    const models = this.sequelize!.models;
    if (!context.event?.publish) return;
    await models.event.create({ name: `${namespace}.${context.event.name ?? name}`, modelId: model.id });
  }

  public async destroyWithCtx(ctx: unknown) {
    return this.destroy({ event: { publish: true } } as object);
  }

  public async saveWithCtx(ctx: unknown, eventOpts?: { name?: string }) {
    return this.save({ event: { ...eventOpts, publish: true } } as object);
  }
}
