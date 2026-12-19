import { MigrationInterface, QueryRunner } from 'typeorm';

export class Comments1700000000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "comment" ("id" SERIAL PRIMARY KEY, "text" text NOT NULL, "postId" integer REFERENCES "blog_post"("id") ON DELETE CASCADE)`);
    await queryRunner.query(`INSERT INTO "comment" ("text") VALUES ('first comment by planted@example.org')`);
  }
}
