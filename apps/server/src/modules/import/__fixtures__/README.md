# Importer fixtures

Responses shaped like each service's **publicly documented** API (see the header of
`../ziflow.ts` and `../frameio.ts` for the doc URLs and the date verified). Every person, id,
name and comment here is made up; no customer data. The keys are `METHOD path` with only the
cursor/page parameters kept; the fake transport in `../import.test.ts` matches on them and
returns generated images for the file links.
