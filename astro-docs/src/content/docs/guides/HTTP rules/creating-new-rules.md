---
title: 'Creating New Rules'
description: 'Step-by-step guide to writing HTTP validation rules'
sidebar:
  order: 2
---

Creating HTTP validation rules in Thymian is straightforward. You can generate a rule scaffold using the CLI or write one from scratch. This guide walks you through both approaches.

## Quick Start with CLI

The fastest way to create a new rule is using the interactive CLI generator:

```bash
thymian generate rule
```

This command guides you through the rule creation process:

1. **Rule name** — Unique identifier for your rule
2. **Severity** — `error`, `warn`, or `hint`
3. **URL** — Link to documentation (optional)
4. **Description** — What the rule validates
5. **Rule types** — One or more of: `static`, `analytics`, `test`, `informational`
6. **Applies to** — Target participants: `client`, `server`, `proxy`, etc.

The CLI generates a rule template that you can copy into your project:

```typescript
import { httpRule } from '@thymian/core';

export default httpRule('your-rule-name').severity('error').type('static', 'analytics').description('Your rule description').appliesTo('server').done();
```

Point the CLI at the generated `.ts` file and it runs — **no build, no bundler, no Node
flags.** `thymian generate rule` only ever emits a file that loads: `.ts` by default, `.cjs`
under `--cjs`, and **never** `.mts`/`.cts`. If `--output` names an extension that conflicts
with the mode (e.g. `--cjs --output foo.js`), the command declines rather than silently
rewriting your path.

:::note
`erasableSyntaxOnly` is **not** required of your rule code. That restriction belongs to Node's
own type-stripping feature, which Thymian's loader does not use — loading goes through [jiti](https://github.com/unjs/jiti)
instead, so `enum`, `namespace`, parameter properties, and decorators all load normally. See
[Loading Rules and Plugins](/references/loading-rules-and-plugins/) for the full loading
contract.
:::

## Writing a Rule from Scratch

### Step 1: Set Up Imports

Start by importing the necessary components:

```typescript
import { httpRule, statusCode, not, responseHeader } from '@thymian/core';
```

The `@thymian/core` package provides both the rule builder and filter expressions for matching HTTP transactions.

### Step 2: Define Rule Metadata

Create the rule with its basic metadata:

```typescript
export default httpRule('ensure-location-on-201').severity('error').type('static', 'analytics', 'test').description('201 Created responses must include a Location header').appliesTo('server');
```

**Best practices:**

- Use descriptive names in kebab-case
- Choose appropriate severity based on requirement criticality
- Include clear descriptions that explain what is validated

### Step 3: Add Validation Logic

Add the validation logic using the common interface. Every validation call names two roles with separate keys:

```typescript
  .rule((ctx) =>
    ctx.validateCommonHttpTransactions({
      appliesTo: statusCode(201),
      violatedWhen: not(responseHeader('location')),
    })
  )
```

This rule:

1. Applies to all transactions with status 201 (`appliesTo`)
2. Reports a violation when the `Location` header is missing (`violatedWhen`)

### Applicability and Violation Condition

- **`appliesTo`** is the rule's **Applicability**: which transactions the rule speaks about, such as "responses with status 201". It is required.
- **`violatedWhen`** is the rule's **Violation Condition**: what is wrong with an applicable transaction, such as "no `Location` header". It is required too. It is either a filter expression (the rule is violated when it matches) or a function that returns results. It runs only on transactions that `appliesTo` accepts.

A transaction outside the rule's applicability is never a violation. An object that leaves out either key does not compile.

Both keys are evaluated against whatever the command observes:

| Command   | `appliesTo` is checked against                                                                                       | `violatedWhen` is checked against |
| --------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `lint`    | the API specification                                                                                                | the same described transaction    |
| `analyze` | the recorded request and response                                                                                    | the same recorded pair            |
| `test`    | the specification, to choose which requests to send, **and then again** against the response that actually came back | the response that came back       |

In `test`, `appliesTo` therefore acts twice. A rule for 405 responses sends requests to operations the specification describes as answering 405, but does not judge a server that answers 204: that transaction is reported as `notApplicable` and listed with a reason saying the live pair is outside the rule's applicability and naming the declared and the live status where they differ. A transaction that is still applicable is judged even when its live status differs from the declared one, and carries an informational status-drift finding that neither skips nor fails it.

:::caution
Put a fact that only live traffic carries in `violatedWhen`, not in `appliesTo`. A header such as `Content-Length` or `Content-Type` is never declared in an OpenAPI description, so a specification cannot answer `responseHeader('content-length')`. In `appliesTo` it would select nothing in `test`, and no request would be sent. Select the transactions by what the specification does know, such as status code and method, and state the live-only part in `violatedWhen`.
:::

### Responses Documented Only Through a Range

An OpenAPI description may document a status code range such as `4XX` instead of each code. Thymian turns that range into one response per registered code in it, so a description that documents only `4XX` still has a `402` response. Such a response is a **Range-Derived Response**: its `derivedFromRange` field names the range it came from (`'4XX'`). A code the description documents on its own always wins over a range for the same status.

A rule about one status code often should not read a `4XX` range as a statement about that code. "A 402 is reserved" would otherwise flag every operation that documents `4XX`. Narrow `appliesTo` with `explicitlyDocumented()`:

```typescript
ctx.validateCommonHttpTransactions({
  appliesTo: and(statusCode(402), explicitlyDocumented()),
  violatedWhen: constant(true),
});
```

`explicitlyDocumented()` judges only the specification. What it answers depends on what the command checks against:

| Checked against                                                        | `explicitlyDocumented()` is                                       |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------- |
| a response in the specification (`lint`, and `test` choosing requests) | false on a range-derived or `default` response, true on any other |
| a recorded response in `analyze`                                       | always true: the server really sent that status                   |
| the response that came back in `test`                                  | always true: the server really sent that status                   |

So the rule above stays silent in `lint` on an operation that documents only `4XX`, sends no request for it in `test`, and still reports a recorded `402` in `analyze`, whatever the specification documents.

- A `default` response documents no code, so `explicitlyDocumented()` is false on it, like every status filter, and `not(explicitlyDocumented())` matches it.
- Inside `responseWith(…)`, in `lint` and `test`, the filter always judges the responses the specification declares: `responseWith(and(statusCode(405), explicitlyDocumented()))` means "the operation documents 405 under its own code". `analyze` does not support `responseWith(…)`: a rule using it there throws `HTTP filter expression "hasResponse" is not supported for SQL translation.`
- It is opt-in: no other status filter changes its meaning. Whether a range counts is a decision per rule.
- It cannot be a `groupBy` key, see [UnsupportedGroupByExpression](/references/errors/unsupported-group-by-expression/).

### Step 4: Complete the Rule

Always end with `.done()`:

```typescript
  .done();
```

## Complete Example

Here's a complete rule that enforces API versioning through custom headers:

```typescript
import { httpRule } from '@thymian/core';
import { constant, not, requestHeader } from '@thymian/core';

export default httpRule('require-api-version-header')
  .severity('error')
  .type('static', 'analytics', 'test')
  .url('https://api-guidelines.mycompany.com/versioning')
  .description('All API requests must include X-API-Version header')
  .appliesTo('client')
  .rule((ctx) => ctx.validateCommonHttpTransactions({ appliesTo: constant(true), violatedWhen: not(requestHeader('x-api-version')) }))
  .done();
```

## Validation Patterns

There are three main patterns for writing the Violation Condition. `appliesTo` is an expression (a function in a lint-only rule, which works on the specification directly); what changes is the form of `violatedWhen`.

### Pattern 1: Expression Condition

Use a filter expression when a simple match says what is wrong:

```typescript
.rule((ctx) =>
  ctx.validateCommonHttpTransactions({
    appliesTo: method('DELETE'),                   // Select DELETE requests
    violatedWhen: not(statusCodeRange(200, 204)),  // Flag if status not 200-204
  })
)
```

Every applicable transaction that matches `violatedWhen` produces one violation.

### Pattern 2: Function Condition

Use a function for conditions an expression can't express, such as parsing a header value, comparing dates or diffing two responses. The function runs only on transactions that `appliesTo` accepts and returns the violations it finds:

```typescript
import { getHeader } from '@thymian/core';

.rule((ctx) =>
  ctx.validateHttpTransactions({
    appliesTo: statusCode(401),
    violatedWhen: (request, response, location) => {
      const authHeader = getHeader(response.headers, 'www-authenticate');

      // A live-only fact, checked on the response that actually came back
      return typeof authHeader === 'undefined' || !isValidAuthHeader(authHeader)
        ? [{ location, violation: { message: 'Invalid WWW-Authenticate header' }, findings: [] }]
        : [];
    },
  })
)
```

### Pattern 3: Grouped Transactions

Use the grouped variant when a violation depends on several transactions together, such as the same URL answered to `GET` and `HEAD`. It takes the same `appliesTo` and `violatedWhen` keys, plus a `groupBy` expression. `violatedWhen` is a function that receives each group, and only applicable transactions reach it:

```typescript
.rule((ctx) =>
  ctx.validateGroupedCommonHttpTransactions({
    appliesTo: and(statusCode(200), or(method('GET'), method('HEAD'))),
    groupBy: url(),
    violatedWhen: (_group, transactions) => {
      const head = transactions.find(([req]) => equalsIgnoreCase(req.method, 'head'));
      const get = transactions.find(([req]) => equalsIgnoreCase(req.method, 'get'));

      if (!head || !get) return [];

      const [, headResponse, location] = head;
      const [, getResponse] = get;

      return headResponse.headers.length < getResponse.headers.length
        ? [{ location, violation: { message: 'HEAD response is missing headers that GET carries' }, findings: [] }]
        : [];
    },
  })
)
```

The location you return says what is at fault. Return the location of one member, as above, when that transaction is wrong. Return the group key, the first argument of `violatedWhen`, when the group as a whole is: Thymian then knows which transactions the violation is about, and a report shows it under the key.

## Common Filter Expressions

Filter expressions from `@thymian/core` let you declaratively match HTTP transactions:

### Request Filters

```typescript
method('GET'); // Match HTTP method
requestHeader('content-type'); // Match header presence
hasRequestBody(); // Has request body
requestMediaType('application/json'); // Match content type
authorization(); // Has authorization
```

### Response Filters

```typescript
statusCode(404); // Match status code
statusCodeRange(400, 499); // Match status range
responseHeader('location'); // Match header presence
hasResponseBody(); // Has response body
responseMediaType('application/json'); // Match content type
explicitlyDocumented(); // Documented under its own code, not only through a range
```

### Logical Operators

```typescript
and(method('POST'), statusCode(201)); // Both must match
or(statusCode(301), statusCode(302)); // Either can match
not(responseHeader('location')); // Must NOT match
xor(...);
```

## Real-World Examples

### Example 1: Enforce Consistent Error Format

Ensure all error responses use Problem Details format:

```typescript
import { httpRule } from '@thymian/core';
import { statusCodeRange, not, responseMediaType } from '@thymian/core';

export default httpRule('errors-use-problem-details')
  .severity('warn')
  .type('static', 'analytics')
  .description('Error responses should use application/problem+json format')
  .appliesTo('server')
  .rule((ctx) => ctx.validateCommonHttpTransactions({ appliesTo: statusCodeRange(400, 599), violatedWhen: not(responseMediaType('application/problem+json')) }))
  .done();
```

### Example 2: Enforce Correlation ID Tracking

Ensure distributed tracing by requiring correlation IDs:

```typescript
import { httpRule } from '@thymian/core';
import { constant, not, requestHeader } from '@thymian/core';

export default httpRule('require-correlation-id')
  .severity('warn')
  .type('static', 'analytics')
  .description('Requests should include X-Correlation-ID for distributed tracing')
  .appliesTo('client')
  .rule((ctx) => ctx.validateCommonHttpTransactions({ appliesTo: constant(true), violatedWhen: not(requestHeader('x-correlation-id')) }))
  .done();
```

### Example 3: Require Deprecation Headers

Ensure deprecated endpoints include proper sunset notices:

```typescript
import { httpRule } from '@thymian/core';
import { path, not, responseHeader } from '@thymian/core';

export default httpRule('deprecated-endpoints-require-sunset')
  .severity('error')
  .type('static', 'analytics')
  .description('Deprecated API endpoints must include Sunset header')
  .appliesTo('server')
  .rule((ctx) => ctx.validateCommonHttpTransactions({ appliesTo: path('/api/v1/*'), violatedWhen: not(responseHeader('sunset')) }))
  .done();
```

## Advanced: Custom Validation Functions

When an expression isn't sufficient, make `violatedWhen` a function:

```typescript
import { httpRule } from '@thymian/core';
import { statusCode, getHeader } from '@thymian/core';

export default httpRule('validate-cache-control-directives')
  .severity('warn')
  .type('test', 'analytics')
  .description('Cache-Control header must include valid directives')
  .appliesTo('server')
  .rule((ctx) =>
    ctx.validateHttpTransactions({
      appliesTo: statusCode(200), // the specification can't declare Cache-Control, so it is checked below
      violatedWhen: (request, response, location) => {
        const cacheControl = getHeader(response.headers, 'cache-control');

        if (typeof cacheControl === 'undefined') return [];

        // Custom parsing and validation
        const directives = parseCacheControl(cacheControl);

        // Return a result for every violation detected
        return hasValidDirectives(directives) ? [] : [{ location, violation: { message: 'Invalid Cache-Control directives' }, findings: [] }];
      },
    }),
  )
  .done();

function parseCacheControl(header: string) {
  // Your parsing logic
}

function hasValidDirectives(directives: any) {
  // Your validation logic
}
```

## Advanced: Overriding the Test and `checkStatusCode`

`.overrideTest()` replaces the `test` behaviour with a test-builder pipeline. Its `.run()` takes a `checkStatusCode` option, which defaults to `true`: when the live status differs from the status the specification declares for the transaction, the test case is skipped before any assertion runs. That guard suits a test that compares the response against the declared one, and hides everything else. Decide it explicitly in every override:

1. **Rule-context calls handle it for you.** `validateCommonHttpTransactions`, `validateHttpTransactions` and `validateGroupedCommonHttpTransactions`, called with `{ appliesTo, violatedWhen }`, do not apply the guard; they ask `appliesTo` again of the live response instead. Prefer them over an override.
2. **An override that asserts only on the live response opts out.** When the selection does not depend on the declared status, pass `checkStatusCode: false`, or a server answering an undeclared status is never judged:

   ```typescript
   singleTestCase()
     .forTransactionsWith(or(method('get'), method('head')))
     .run({ checkStatusCode: false })
     .expectForTransactions(not(statusCode(501)))
     .done();
   ```

3. **A replay opts out on its replayed step.** A replay that expects another status than the declared one — a `304`, a `412`, a `4xx` — would otherwise be skipped exactly when the server behaves correctly. Keep the guard on the seeding step, which must produce the declared response the replay is built from:

   ```typescript
   singleTestCase()
     .forTransactionsWith(and(method('GET'), statusCode(200)))
     .run() // seeding step: keeps the guard
     .replayStep((step) => step.set(requestHeader('if-none-match'), responseHeader('etag')).run({ checkStatusCode: false }).done())
     .transactions(([, replayed]) => {
       /* expect 304 on replayed.response */
     })
     .done();
   ```

4. **An override that selects by declared status states its applicability on the live response.** Pass `checkStatusCode: false` and skip with `skipIf(not(statusCode(…)), reason)`, so its reason reads like the rule-context calls'. The pair is reported `skipped`, where a rule-context call reports it `notApplicable`:

   ```typescript
   singleTestCase()
     .forTransactionsWith(statusCode(401))
     .run({ authorize: false, checkStatusCode: false })
     .skipIf(not(statusCode(401)), "The live pair is outside the rule's applicability (the specification declares 401, the server answered another status).")
     .expectForTransactions(responseHeader('www-authenticate'))
     .done();
   ```

An override that compares the response against the declared one, with `checkBody`, `checkHeaders` or `expectStatusCode`, keeps the default.

## Common Pitfalls

### 1. Forgetting `.done()`

Always end your rule definition with `.done()`:

```typescript
// ❌ Missing .done()
export default httpRule('my-rule')
  .severity('error')
  .type('static')
  .rule((ctx) => { ... });

// ✅ Correct
export default httpRule('my-rule')
  .severity('error')
  .type('static')
  .rule((ctx) => { ... })
  .done();  // Don't forget!
```

### 2. Using Wrong Filter Combination

Ensure your filter logic matches your intent:

```typescript
// ❌ This will never match (GET is not POST)
and(method('GET'), method('POST'));

// ✅ Use OR for alternatives
or(method('GET'), method('POST'));
```

## Next Steps

Now that you know how to create rules:

- [Test your rule](/guides/http-rules/testing-rules/) in every validation context it declares
- Explore [rule types in depth](/concepts/rule-types/) to understand context-specific features
- Learn about [combining rule types](/guides/http-rules/combining-types/) for hybrid rules
- See [how to use rules](/guides/http-rules/how-to-use-rules/) in your projects
