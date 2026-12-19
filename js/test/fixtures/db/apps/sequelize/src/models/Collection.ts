import { Table, Column, BeforeDestroy, AfterUpdate } from 'sequelize-typescript';
import { BaseModel } from './base/BaseModel';

@Table({ tableName: 'collections', modelName: 'collection' })
export default class Collection extends BaseModel {
  @Column name: string;

  @BeforeDestroy
  static clearName = async (model: Collection) => {
    model.name = '';
    await model.save({ hooks: false });
  };

  // Only when the name changed: not said.
  @AfterUpdate
  static async renamed(model: Collection, context: object) {
    if (model.changed('name')) await this.insertEvent('rename', model, context);
  }

  static async findByPkWithCtx(id: string): Promise<Collection | null> {
    return this.findByPk(id);
  }
}
