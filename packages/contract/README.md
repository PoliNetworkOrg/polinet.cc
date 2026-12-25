# @polinetwork/polinet.cc

The [ts-rest](https://ts-rest.com) contract and [zod](https://zod.dev) schemas of the
[polinet.cc](https://github.com/PoliNetworkOrg/polinet.cc) URL shortener API, for calling it from
TypeScript with full type safety.

## Install

```sh
npm install @polinetwork/polinet.cc @ts-rest/core@3.53.0-rc.1 zod
```

- **zod 4** (`^4.1.11`) and `@ts-rest/core` are peer dependencies, so your project keeps a single copy of each.
- `@ts-rest/core` must be the **3.53 release candidate**: the current stable version, 3.52, only supports zod 3.
- Set `skipLibCheck: true` in your `tsconfig.json`: ts-rest's own type declarations still refer to zod 3 types.
- The package is ESM only.

## Usage

```ts
import { contract } from "@polinetwork/polinet.cc"
import { initClient } from "@ts-rest/core"

const polinetcc = initClient(contract, {
  baseUrl: "https://polinet.cc/api",
  baseHeaders: { authorization: `Bearer ${process.env.POLINETCC_API_TOKEN}` },
  validateResponse: true,
})

const res = await polinetcc.upsertNamespacedUrl({
  params: { namespace: "g", shortCode: "ABC01" },
  body: { url: "https://example.com", tags: ["example"] },
})

if (res.status === 200 || res.status === 201) {
  console.log(res.body.short_code, res.body.updated_at)
} else {
  console.error(res.status, res.body)
}
```

Keep `validateResponse: true`. Without it dates are typed as `Date` but arrive as strings.

The schemas and their types are exported too, for example `URLRecord`, `UrlRecord`, `SyncResult` and
`upsertNamespacedUrlSchema`.

## Authentication

Every endpoint needs `Authorization: Bearer <token>`, unless the deployment has login disabled. A missing or
invalid token is answered with 401, one without the needed permission with 403.

| Token | Created from | Works on |
| --- | --- | --- |
| Service token (`pns_…`) | `/admin`, by an admin, for one namespace | Only `/namespaces/<its namespace>/…`, read and write. Use this for services |
| Personal token | `/admin`, account menu | Everything its role allows: viewers read, admins also write, except into namespaces that have a service token |

Keep tokens on the server, never in a browser bundle.

## Releasing

The version is independent of the app's. While on `0.x`, bump the minor version for breaking changes and the
patch version for everything else.

1. Bump `version` in `packages/contract/package.json` in a pull request and merge it.
2. Wait for `main` to be deployed, so no release describes endpoints that aren't live.
3. Tag that commit on `main` and push the tag:

   ```sh
   git tag contract-v0.1.0 && git push origin contract-v0.1.0
   ```

[`publish-contract.yml`](https://github.com/PoliNetworkOrg/polinet.cc/blob/main/.github/workflows/publish-contract.yml)
checks that the tagged commit is on `main` and that the tag matches the version, runs the tests and publishes to npm.
Prereleases such as `0.2.0-rc.1` go to the `next` dist-tag, everything else to `latest`.

### One-time setup

Publishing uses npm [trusted publishing](https://docs.npmjs.com/trusted-publishers), so no npm token is stored. An owner
of the `@polinetwork` npm organization adds the trusted publisher in the package's settings: GitHub Actions,
organization `PoliNetworkOrg`, repository `polinet.cc`, workflow `publish-contract.yml`, no environment. If npm only
offers this for a package that already exists, first publish a placeholder by hand with version `0.0.0`.
