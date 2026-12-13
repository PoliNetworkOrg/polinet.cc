import { notFound, RedirectType, redirect } from "next/navigation"
import { NAMESPACE_NAME_PATTERN } from "@/lib/codes"
import { urlService } from "@/lib/url-service"
import { isHttpUrl } from "@/lib/validations"

interface Props {
  params: Promise<{
    // the namespace; it shares the segment name with the root redirect
    slug: string
    code: string
  }>
}

export default async function NamespacedRedirectPage({ params }: Props) {
  const { slug: namespace, code } = await params

  // namespace names are lower-case: `/G/…` is not `/g/…`. An unknown
  // namespace looks the same as an unknown code.
  if (!NAMESPACE_NAME_PATTERN.test(namespace)) notFound()

  const target = await urlService.resolveClickTarget(code, namespace)
  if (!target || !isHttpUrl(target.originalUrl)) {
    notFound()
  }

  urlService.recordClick(target).catch(console.error)
  redirect(target.originalUrl, RedirectType.push)
}
