import type { MetadataRoute } from "next"
import { namespaceService } from "@/lib/namespace-service"

// follows the registry, which `next build` can't read
export const dynamic = "force-dynamic"

/** Keeps crawlers out of every namespace; root links stay open to them. */
export default async function robots(): Promise<MetadataRoute.Robots> {
  const namespaces = await namespaceService.listNamespaces()
  return {
    rules: {
      userAgent: "*",
      // with the slash, or `/g` would cover root codes such as `/guide` too
      disallow: namespaces.map(({ name }) => `/${name}/`),
    },
  }
}
