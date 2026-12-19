import { Table, Column, Model } from 'sequelize-typescript';

// paranoid: destroy() only sets deletedAt.
@Table({ tableName: 'stars', paranoid: true })
export default class Star extends Model {
  @Column documentId: string;
}
