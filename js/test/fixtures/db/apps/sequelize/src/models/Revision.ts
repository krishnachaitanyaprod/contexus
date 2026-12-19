import { Table, Column, Model, BelongsTo, ForeignKey, DataType } from 'sequelize-typescript';
import Document from './Document';

@Table({ tableName: 'revisions' })
export default class Revision extends Model {
  @ForeignKey(() => Document) @Column(DataType.UUID) documentId: string;
  @BelongsTo(() => Document, 'documentId') document: Document;
}
