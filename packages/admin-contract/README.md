# Admin HTTP contract (SL-006, first offline slice)

`decodeAdminError` decodes the Shoug Link Problem Details fields specified in
[the Admin API design](../../docs/design/04-api-security.md).
Call it only for unsuccessful responses and pass the observed HTTP status,
the Content-Type header, and a body already read within the caller's limits.
The HTTP status remains authoritative; non-Problem Details and invalid bodies
return the status alone so an Access/WAF HTML response does not break handling.
The structured strings are response data, not trusted control inputs or HTML.

The `@shoug-link/admin-contract/links` subpath contains the shared Zod link
schemas and their TypeScript types. The Worker uses these for OpenAPI 3.1
and request validation. The [external SDK](../admin-sdk/README.md) uses
the same schemas to validate requests and responses.
