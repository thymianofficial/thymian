---
title: 'Combining Different Rule Types'
description: 'Writing hybrid rules that work across multiple contexts'
---

One of the most powerful features of the HTTP linter is the ability to write a single rule that works across multiple validation contexts. This prevents API drift and ensures consistent governance throughout the development lifecycle.

## The Common Interface

The **common interface** allows you to write validation logic once and have it automatically work in lint, test, and analyze contexts:

```typescript
import { httpRule, statusCode, not, responseHeader } from '@thymian/core';

export default httpRule('hybrid-rule')
  .severity('error')
  .type('static', 'analytics', 'test') // All three contexts
  .description('401 responses must include WWW-Authenticate header')
  .appliesTo('server')
  .rule((ctx) => ctx.validateCommonHttpTransactions({ appliesTo: statusCode(401), violatedWhen: not(responseHeader('www-authenticate')) }))
  .done();
```

This single rule:

- **Lint** — Validates spec definitions
- **Test** — Tests live endpoints
- **Analyze** — Analyzes recorded traffic

## How It Works

```mermaid
flowchart LR
    A[Rule Definition<br/>Common Interface] --> B{Context Type}

    B -->|static| C[LintContext]
    B -->|test| D[TestContext]
    B -->|analytics| E[AnalyzeContext]

    C --> F[Reads ThymianFormat<br/>Validates Spec]
    D --> G[Generates Tests<br/>Executes Requests]
    E --> H[Queries Database<br/>Analyzes Traffic]

    F --> I[Reports]
    G --> I
    H --> I
```

The HTTP linter automatically adapts your rule logic to each context:

1. **In lint mode** — Extracts transactions from OpenAPI spec
2. **In test mode** — Generates and executes HTTP tests
3. **In analyze mode** — Queries database and validates transactions

The two keys mean the same thing in every mode. `appliesTo` is the rule's **Applicability**: which transactions it speaks about. `violatedWhen` is its **Violation Condition**: what is wrong with them, checked only on transactions `appliesTo` accepts. In `test`, `appliesTo` is checked twice: against the specification to choose which requests to send, then against the response that came back. A response it rejects is never a violation. A fact only live traffic carries, such as a `Content-Length` header, belongs in `violatedWhen`.

A rule about one status code can leave out the responses an API Specification documents only through a range such as `4XX` with `and(statusCode(402), explicitlyDocumented())`. That filter judges only the specification: in `lint` and when `test` chooses which requests to send, it rejects a range-derived or `default` response; against a recorded response in `analyze` and the response that came back in `test`, it is always true, because the server really sent that status. Inside `responseWith(…)` it judges the declared responses, in `lint` and `test`; `analyze` does not support `responseWith(…)` and throws on it. See [Responses Documented Only Through a Range](/guides/http-rules/creating-new-rules/#responses-documented-only-through-a-range).

## When to Use Hybrid Rules

### Use Case 1: Prevent API Drift

Validate that your implementation matches your specification:

```typescript
import { httpRule } from '@thymian/core';
import { constant, not, requestHeader } from '@thymian/core';

export default httpRule('require-api-version-header')
  .severity('error')
  .type('static', 'test') // Spec AND implementation
  .description('All API requests must include X-API-Version header')
  .appliesTo('client')
  .rule((ctx) => ctx.validateCommonHttpTransactions({ appliesTo: constant(true), violatedWhen: not(requestHeader('x-api-version')) }))
  .done();
```

**Benefits:**

- Catches spec issues during design (lint)
- Catches implementation issues during testing (test)
- Ensures spec and implementation stay in sync

### Use Case 2: Continuous Validation

Validate behavior from testing through production:

```typescript
import { httpRule } from '@thymian/core';
import { statusCodeRange, not, responseMediaType } from '@thymian/core';

export default httpRule('errors-use-problem-details')
  .severity('warn')
  .type('test', 'analytics') // Testing AND production
  .description('Error responses should use application/problem+json')
  .appliesTo('server')
  .rule((ctx) => ctx.validateCommonHttpTransactions({ appliesTo: statusCodeRange(400, 599), violatedWhen: not(responseMediaType('application/problem+json')) }))
  .done();
```

**Benefits:**

- Validates during integration testing (test)
- Monitors production traffic (analyze)
- Catches regressions in either environment

### Use Case 3: Complete Coverage

Validate at all stages of development:

```typescript
import { httpRule } from '@thymian/core';
import { statusCode, not, responseHeader } from '@thymian/core';

export default httpRule('complete-coverage')
  .severity('error')
  .type('static', 'test', 'analytics') // Everywhere
  .description('500 responses must include Content-Type header')
  .appliesTo('server')
  .rule((ctx) => ctx.validateCommonHttpTransactions({ appliesTo: statusCode(500), violatedWhen: not(responseHeader('content-type')) }))
  .done();
```

**Benefits:**

- Catches design issues (lint)
- Validates implementation (test)
- Monitors production (analyze)
- Maximum confidence

## Context-Specific Overrides

Sometimes the common interface isn't sufficient and you need different logic for each context. Use override methods:

### Override Pattern

```typescript
export default httpRule('rule-with-overrides')
  .severity('error')
  .type('static', 'test', 'analytics')
  .description('Rule with context-specific logic')
  .appliesTo('server')
  // Common logic (optional when overriding)
  .rule((ctx) => ctx.validateCommonHttpTransactions({ appliesTo: statusCode(401), violatedWhen: not(responseHeader('www-authenticate')) }))
  // Override for test context
  .overrideTest((ctx) => {
    // Custom test logic
  })
  .done();
```

### When to Override

Override a specific context when:

- ✅ Common interface is insufficient for that context
- ✅ You need access to context-specific APIs
- ✅ Performance optimization is needed
- ✅ The logic fundamentally differs between contexts

### Example: Override Test Context

```typescript
import { httpRule } from '@thymian/core';
import { and, method, not, responseHeader, statusCode } from '@thymian/core';
import { singleTestCase } from '@thymian/core';

export default httpRule('401-with-custom-test')
  .severity('error')
  .type('static', 'analytics', 'test')
  .description('401 responses must include WWW-Authenticate header')
  .appliesTo('server')
  // Common logic for static and analytics
  .rule((ctx) => ctx.validateCommonHttpTransactions({ appliesTo: statusCode(401), violatedWhen: not(responseHeader('www-authenticate')) }))
  // Custom test logic
  .overrideTest((testContext) =>
    testContext.httpTest(
      singleTestCase()
        .forTransactionsWith(and(not(method('HEAD')), statusCode(401)))
        .run({ authorize: false })
        .expectForTransactions(responseHeader('www-authenticate'))
        .done(),
    ),
  )
  .done();
```

**Why override?**

- Static and analyze only inspect responses that already exist, so the common logic is enough
- Test has to provoke the 401 itself: `authorize: false` withholds credentials so the server actually answers with 401
- Selecting on `statusCode(401)` pins each test case to the transaction that declares the 401, so the harness compares the live response against 401 rather than against another documented status

## Common Hybrid Patterns

### Pattern 1: Lint + Analyze

Perfect for validating design and production traffic without active testing:

```typescript
.type('static', 'analytics')
.rule((ctx) =>
  ctx.validateCommonHttpTransactions({
    appliesTo: and(method('DELETE'), statusCodeRange(200, 299)),
    violatedWhen: not(or(statusCode(200), statusCode(204))),
  })
)
```

**Use when:**

- Design validation is important
- Production monitoring is needed
- Active testing is not feasible

### Pattern 2: Lint + Test

Ideal for preventing drift between specification and implementation:

```typescript
.type('static', 'test')
.rule((ctx) =>
  ctx.validateCommonHttpTransactions({
    appliesTo: method('TRACE'),
    violatedWhen: hasRequestBody(),
  })
)
```

**Use when:**

- Specification-first workflow
- Integration testing is standard
- Production monitoring is not needed

### Pattern 3: Test + Analytics

Best for runtime validation without spec checking:

```typescript
.type('test', 'analytics')
.rule((ctx) =>
  ctx.validateCommonHttpTransactions({
    appliesTo: and(statusCode(200), requestHeader('if-none-match')),
    violatedWhen: not(responseHeader('etag')),
  })
)
```

**Use when:**

- No formal specification exists
- Both testing and production validation are needed
- Design-time checking is not relevant

### Pattern 4: All Three Contexts

Maximum coverage across all stages:

```typescript
.type('static', 'test', 'analytics')
.rule((ctx) =>
  ctx.validateCommonHttpTransactions({
    appliesTo: statusCode(201),
    violatedWhen: not(responseHeader('location')),
  })
)
```

**Use when:**

- Critical requirements need full coverage
- API governance is paramount
- Preventing issues at any stage is important

## Advanced: Grouped Validation

For rules that compare multiple transactions, use grouped validation:

```typescript
import { httpRule } from '@thymian/core';
import { and, or, method, statusCode, url, equalsIgnoreCase } from '@thymian/core';

export default httpRule('head-matches-get-headers')
  .severity('warn')
  .type('static', 'analytics', 'test')
  .description('HEAD and GET responses should have same headers')
  .appliesTo('server')
  .rule((ctx) =>
    ctx.validateGroupedCommonHttpTransactions({
      appliesTo: and(statusCode(200), or(method('GET'), method('HEAD'))),
      groupBy: url(), // Group by URL
      violatedWhen: (_, transactions) => {
        const getTransaction = transactions.find(([req]) => equalsIgnoreCase(req.method, 'get'));
        const headTransaction = transactions.find(([req]) => equalsIgnoreCase(req.method, 'head'));

        if (!getTransaction || !headTransaction) {
          return [];
        }

        const [, getResponse] = getTransaction;
        const [, headResponse, headLocation] = headTransaction;

        if (arraysEqual(getResponse.headers, headResponse.headers)) {
          return [];
        }

        return [
          {
            location: headLocation,
            violation: { message: 'HEAD response headers differ from GET' },
            findings: [],
          },
        ];
      },
    }),
  )
  .done();

function arraysEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((val, idx) => val === b[idx]);
}
```

`appliesTo` picks the transactions that are grouped. Only those reach `violatedWhen`, which is called once per group.

This pattern works across all contexts because:

- **Lint** — Groups transactions defined in spec
- **Test** — Generates both GET and HEAD tests, then compares
- **Analyze** — Groups recorded transactions by URL

## Best Practices

### 1. Start with Common Interface

Always start with the common interface:

```typescript
// ✅ Good: Try common interface first
.rule((ctx) =>
  ctx.validateCommonHttpTransactions({ appliesTo, violatedWhen })
)
```

Only override when necessary:

```typescript
// ✅ Good: Override only when needed
.rule((ctx) => { /* common logic */ })
.overrideTest((ctx) => { /* test-specific logic */ })
```

### 2. Use Type Combinations Thoughtfully

Choose type combinations based on your needs:

```typescript
// ✅ Prevents drift
.type('static', 'test')

// ✅ Monitors testing and production
.type('test', 'analytics')

// ✅ Maximum coverage
.type('static', 'test', 'analytics')

// ❌ Redundant (choose based on need)
.type('static')  // When test or analytics would add value
```

### 3. Keep Rules Focused

Each rule should validate one thing:

```typescript
// ✅ Good: Focused validation
httpRule('require-correlation-id')
  .type('static', 'analytics')
  .rule((ctx) => {
    /* single concern */
  });

// ❌ Avoid: Multiple concerns in one rule
httpRule('request-requirements') // Too broad
  .rule((ctx) => {
    /* validates multiple things */
  });
```

## Next Steps

- See [how to use rules](/guides/http-rules/how-to-use-rules/) in your projects
- Explore the [CLI tools](/references/cli/) for managing rules
