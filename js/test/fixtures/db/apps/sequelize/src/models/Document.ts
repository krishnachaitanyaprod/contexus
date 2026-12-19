import { Table, Column, Model, BelongsTo, ForeignKey, BeforeDestroy, DataType } from 'sequelize-typescript';
import User from './User';
import Revision from './Revision';

@Table({ tableName: 'documents', modelName: 'document' })
export default class Document extends Model {
  @Column(DataType.STRING) title: string;
  @ForeignKey(() => User) @Column(DataType.UUID) createdById: string;
  @BelongsTo(() => User, { foreignKey: 'createdById', onDelete: 'CASCADE' }) createdBy: User;

  @BeforeDestroy
  static async removeRevisions(model: Document) {
    await Revision.destroy({ where: { documentId: model.id } });
  }
}
