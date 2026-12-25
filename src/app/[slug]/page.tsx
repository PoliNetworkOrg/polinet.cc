import { isHttpUrl } from "@polinetwork/polinet.cc"
import { notFound, RedirectType, redirect } from "next/navigation"
import { urlService } from "@/lib/url-service"

interface Props {
  params: Promise<{
    // a root short code; `[slug]/[code]` reads it as a namespace instead
    slug: string
  }>
}

export default async function RedirectPage({ params }: Props) {
  const { slug } = await params

  // matches the primary code or an alias
  const target = await urlService.resolveClickTarget(slug)
  if (!target || !isHttpUrl(target.originalUrl)) {
    notFound()
  }

  urlService.recordClick(target).catch(console.error)
  redirect(target.originalUrl, RedirectType.push)
}
