import { model } from "@medusajs/framework/utils"

const Product = model.define("Product", {
  id: model.id().primaryKey(),
  title: model.text(),
}).cascades({ delete: ["variants"] })

export default Product
