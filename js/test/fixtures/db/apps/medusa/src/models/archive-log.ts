import { model } from "@medusajs/framework/utils"

export const ArchiveLog = model.define("archive_log", {
  id: model.id().primaryKey(),
  product_id: model.text(),
})
