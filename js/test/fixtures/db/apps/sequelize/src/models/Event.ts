import { Table, Column, Model } from 'sequelize-typescript';

@Table({ tableName: 'events', modelName: 'event' })
export default class Event extends Model {
  @Column name: string;
}
