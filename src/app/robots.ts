import type { MetadataRoute } from "next"
import { namespaceService } from "@/lib/namespace-service"

// follows the registry, which `next build` can't read
export const dynamic = "force-dynamic"

/**
 * Keeps crawlers out of every namespace that isn't public. Links at the root
 * and in public namespaces stay open to them, so they can be previewed.
 */
export default async function robots(): Promise<MetadataRoute.Robots> {
  const names = await namespaceService.listProtectedNames()
  return {
    rules: {
      userAgent: "*",
      // with the slash, or `/g` would cover root codes such as `/guide` too
      disallow: names.map((name) => `/${name}/`),
    },
  }
}
