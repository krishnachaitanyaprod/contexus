import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

export const requireRole = (role: string) => (req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) => {
  if ((req as unknown as { auth_context?: { role?: string } }).auth_context?.role !== role) return res.status(403).json({ message: "Forbidden" })
  next()
}
