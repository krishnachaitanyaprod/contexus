import { defineMiddlewares } from "@medusajs/framework/http"
import { requireRole } from "./require-role"

export default defineMiddlewares({
  routes: [
    { matcher: "/admin/products/:id", method: ["DELETE"], middlewares: [requireRole("admin")] },
    { matcher: "/admin/orders*", middlewares: [requireRole("clerk")] },
  ],
})
