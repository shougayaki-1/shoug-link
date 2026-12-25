# Admin HTTP contract (SL-006, first offline slice)

`decodeAdminError` decodes the Shoug Link Problem Details fields specified in
[the Admin API design](../../docs/design/04-api-security.md).
Call it only for unsuccessful responses and pass the observed HTTP status,
the Content-Type header, and a body already read within the caller's limits.
The HTTP status remains authoritative; non-Problem Details and invalid bodies
return the status alone so an Access/WAF HTML response does not break handling.
The structured strings are response data, not trusted control inputs or HTML.

Validated offline with `pnpm check`. This does not add an HTTP client or route,
configure Access, select an ETag encoding or `If-Match` expression policy, assign
server problem codes, or validate the pending OpenAPI schema.
