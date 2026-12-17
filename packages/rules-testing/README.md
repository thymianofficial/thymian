<!-- HEADER:START - Do not remove or modify this section -->
<div align="center">
  <img src="https://raw.githubusercontent.com/thymianofficial/thymian/main/astro-docs/src/assets/logo.svg" alt="Thymian Logo" width="200"/>

# Thymian

**Add resilience and HTTP conformance to your API development workflow**

[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL%203.0-green.svg)](https://github.com/thymianofficial/thymian/blob/main/LICENSE)
[![CI](https://github.com/thymianofficial/thymian/actions/workflows/ci.yaml/badge.svg)](https://github.com/thymianofficial/thymian/actions/workflows/ci.yaml)
[![Documentation](https://img.shields.io/badge/docs-thymian.dev-green.svg)](https://thymian.dev)
[![Discord](https://img.shields.io/discord/1440702693768429791?logo=discord&label=Discord&color=5865F2)](https://discord.gg/TRSwCxbz9f)
[![Reddit](https://img.shields.io/badge/Reddit-ThymianOfficial-FF4500?logo=reddit)](https://www.reddit.com/r/ThymianOfficial/)
[![Twitter](https://img.shields.io/badge/Twitter-@thymiandev-1DA1F2?logo=x)](https://x.com/thymiandev)

</div>
<!-- HEADER:END -->

## @thymian/rules-testing

Test a rule through the real engine of a validation context it declares. You build the API the rule is tested against as a Thymian format with the factories of `@thymian/core-testing`, hand it to `createRuleTester`, and get back plain data: one execution per transaction of the format. No test framework is required or assumed.

## Installation

```bash
npm install --save-dev @thymian/rules-testing @thymian/core-testing
```

## Usage

```typescript
import { addTransaction, createBadRequestResponse, createCreatedResponse, createGetRequest, createOkResponse, createPostRequest, createRequiredParameter, createThymianFormat } from '@thymian/core-testing';
import { createRuleTester } from '@thymian/rules-testing';

import createdResponsesHaveLocation from './created-responses-have-location.rule.js';

const format = createThymianFormat();
const launchesListed = addTransaction(format, createGetRequest({ path: '/launches' }), createOkResponse());
const launchCreated = addTransaction(format, createPostRequest({ path: '/launches' }), createCreatedResponse({ headers: { location: createRequiredParameter() } }));
// One operation with two answers is two transactions on the same request.
const createAstronaut = createPostRequest({ path: '/astronauts' });
const astronautCreated = addTransaction(format, createAstronaut, createCreatedResponse());
const astronautRejected = addTransaction(format, createAstronaut, createBadRequestResponse());

const ruleTester = createRuleTester(createdResponsesHaveLocation);
const expected = [
  { location: { elementId: launchesListed }, status: 'notApplicable' },
  { location: { elementId: launchCreated }, status: 'passed' },
  {
    location: { elementId: astronautCreated },
    status: 'failed',
    severity: 'warn',
    message: 'A 201 Created response must name the new resource in a Location header',
  },
  { location: { elementId: astronautRejected }, status: 'notApplicable' },
];

expect(await ruleTester.runLint(format)).toMatchObject(expected);
expect(await ruleTester.runTest(format)).toMatchObject(expected);
expect(await ruleTester.runAnalyze(format)).toMatchObject(expected);
```

`createRuleTester(rule)` gives one method per validation context: `runLint` evaluates the rule in `static`, with the context `thymian lint` uses, `runTest` in `test`, with the one `thymian test` uses, `runAnalyze` in `analytics`, with the one `thymian analyze` uses. Each returns a list of the same shape in the same order. Calling the method of a context the rule does not declare throws.

### The server in `test`

`test` opens no port and sends nothing over the network. The tester builds each request from the format, with the examples the format carries, and the request is answered in-process.

**Without your saying anything, the server answers as the format declares:** the conforming response of a transaction has the declared status, every declared header (required or not) with a value, the declared media type as `content-type`, and a body where the response declares a schema. A value is the first example of its schema, else its `const`, first `enum` member or `default`, else the plainest value of its type. So a format gives the same result in `test` as in `static`.

**A server that deviates** is a function. It is given the id of the transaction the request is aimed at, the conforming response and the request that was sent, and returns the response:

```typescript
await ruleTester.runTest(format, {
  respond: ({ transaction, conforming }) => (transaction === launchCreated ? { ...conforming, headers: {} } : conforming),
});
```

Here `launchCreated` is `failed`: the server dropped the `Location` header the format declares. One condition can change many answers, for example `conforming.statusCode >= 400`. One operation with two answers gets two requests, one aimed at each transaction.

The tester does not ask the rule about a transaction in `test`, and gives a `reason`, when:

- **The live pair is outside the rule's applicability**, for example because the server answers another status than the transaction declares. The transaction is `notApplicable`, as `thymian test` reports it.
- **The request cannot be built**, for example for a path parameter without an example: give its schema one, `createRequiredParameter({ schema: createStringSchema({ examples: ['apollo-11'] }) })`. The transaction is `skipped`.

### The traffic in `analytics`

`analytics` reads no recording from disk: the analyzer is handed traffic held in memory, with the format present, as `thymian analyze` hands it a HAR file together with the specification.

**The traffic is every transaction of the format recorded once, conforming:** the request the tester would send for it, with the examples the format carries and the media type the format declares for it as `content-type`, answered with the conforming response described above. So a rule that judges a transaction by what the format declares gives the same executions in `analytics` as in `static` and `test`.

Each pair is recorded the way traffic read from a HAR file is by default, as a user agent talking to an origin server, so a rule that speaks about one participant (`.appliesTo('server')`) is asked about it. A rule about an intermediary, or about a message with a Capture Gap, is asked about a trace you hand in (see **A trace of several hops** below).

The analyzer locates an execution on the transaction of the format the recorded pair matches, so you name a transaction by the same id as in the other contexts. A rule that reads captured transactions or whole traces locates an execution on the label it is given: it keeps that location and is listed in the place of the transaction the recorded pair matched (see **Order** below). An execution the rule locates on any other string keeps that location and comes last. Traffic you hand in is listed per recording instead (see **Traffic you hand in** below).

The analyzer recognises a transaction in a recording by method, origin, path, status and media types, as it does for real traffic. Where that does not single out the transaction you added, `analytics` differs from `static` and `test`: two answers of one request with the same status and media type match neither, so both are `notApplicable` and an execution on their recording keeps its label; and a recording of `/launches/{id}` with the example `latest` is taken for a transaction on the literal path `/launches/latest` when the format has one. And the label of a recording names the method, the URL, the status and the response's media type, but not the request's: where recordings of two transactions share one, an execution on it comes after the transactions, and both transactions are listed as if the rule had said nothing about them.

A request that cannot be built, for example for a path parameter without an example, makes `analytics` throw and name the transaction: there is nothing to record for it. Give the parameter's schema an example, as for `test`.

A `default` transaction is not recorded: its response declares no status to answer with. It is listed with the transactions that were never recorded, as `notApplicable`. To record one, name the status it answers with in `recorded`.

**Traffic you hand in** replaces it. `traffic` is a list of recordings: recorded pairs, each a request and its response as plain HTTP objects, and traces of several hops (below). `recorded(format, transactionId, overrides?)` gives the conforming pair of a transaction, so you write only what deviates:

```typescript
import { createRuleTester, recorded } from '@thymian/rules-testing';

const executions = await ruleTester.runAnalyze(format, {
  traffic: [recorded(format, launchCreated), recorded(format, launchCreated, { response: { headers: {} } })],
});

expect(executions).toMatchObject([
  { location: { elementId: launchCreated }, status: 'passed' },
  { location: { elementId: launchCreated }, status: 'failed' },
  { location: { elementId: launchesListed }, status: 'notApplicable' },
  // ...every other transaction of the format, none of them recorded
]);
```

A transaction may be recorded several times, and each recording is judged on its own: here the second one dropped the `Location` header the format declares. The list is then in another order than for `static`: one entry per recording, in traffic order; then the transactions that were never recorded, as `notApplicable`; then executions on any other location.

An override replaces a field of the conforming request or response as a whole: `{ request: { headers: { authorization: 'Bearer apollo' } } }` records exactly that request header, which is how a rule about a request header is tested. One thing is kept: the media type the format declares is still named as `content-type`, because the analyzer recognises the transaction by it, unless the headers you give name a `content-type` themselves. `recorded` throws for an id the format has no transaction with, for a request that cannot be built, and for a `default` transaction unless the override names its status: `{ response: { statusCode: 503 } }`.

A recording that the analyzer matches to no transaction of the format has no transaction to appear on. When its request still matches an operation and only the response is undocumented, for example one with another status or media type, what the rule says about it is located on that operation's request node. Otherwise, for example for another path, it is located on a free string, the label of the recording. Either way it comes last:

```typescript
const executions = await ruleTester.runAnalyze(format, {
  traffic: [recorded(format, launchCreated, { request: { path: '/probes' }, response: { headers: {} } })],
});

expect(executions.at(-1)).toMatchObject({ location: expect.stringContaining('/probes'), status: 'failed' });
```

The analyzer names the transaction or the label an execution is about, not the recording. With two recordings or more, `createRuleTester` therefore also runs the rule on each recording alone, a trace as a whole, never one hop of it. When those runs together report what the whole run reports, ignoring order, each recording's place lists everything the rule reported in its own run, in the order reported, each execution keeping its location; a recording it reported nothing on is `passed` when the rule applied to anything in its own run, and `notApplicable` otherwise. A recording that matches no transaction comes last, after the transactions that were never recorded.

A rule that compares recordings with each other says something else about a recording that stands alone, so for it `createRuleTester` places what the whole run reported by location: what the rule reports on a transaction appears on every recording of it, an execution on the transaction a later hop of a trace matches sits in that transaction's place, and an execution on a label that an unmatched recording shares with a matched one sits in the matched one's place. A recording it reported nothing on is `passed` when the rule applies to the transaction any of its hops matched.

**A trace of several hops** is handed in as core's `CapturedTrace`, side by side with recorded pairs in one `traffic` list. It is stored as you write it, with the role each message carries in `meta.role` and its Capture Gaps in `meta.captureGaps`, so a rule that reads whole traces, speaks about an intermediary, or reacts to a part of a message that was not captured is asked about it. A trace of one hop is a trace too:

```typescript
import type { CapturedTrace } from '@thymian/core';

const { request, response } = recorded(format, launchesListed);
const throughProxy: CapturedTrace = [
  { request: { data: { ...request, headers: { 'x-request-id': 'apollo-11' } }, meta: { role: 'user-agent' } }, response: { data: response, meta: { role: 'proxy' } } },
  { request: { data: { ...request, headers: {} }, meta: { role: 'proxy' } }, response: { data: response, meta: { role: 'origin server' } } },
];

const executions = await createRuleTester(proxiesForwardRequestId).runAnalyze(format, { traffic: [throughProxy] });

expect(executions[0]).toMatchObject({ location: expect.stringContaining('/launches'), status: 'failed' });
```

A trace is one recording, of the transaction its first hop matches. What the rule says about it in its own run, on the trace's label, on the label of any of its hops, or on the transaction a later hop matches, is listed in that place and keeps its location. A transaction only a later hop matches is `notApplicable` in its own place. A trace whose first hop matches no transaction has no place of its own. `.appliesTo` selects hops for the calls that read transactions, such as `validateCapturedHttpTransactions`; a rule that reads whole traces is handed every trace and checks roles itself. An empty trace makes `runAnalyze` throw: `Cannot analyze traffic entry N: a trace needs at least one hop.`

### Any rule runs

**A rule that ships with severity `off`** runs like any other, so a rule that is only switched on by a config or a profile is testable as it ships. A `failed` execution carries the severity the rule declares, here `off`.

**A rule with options** gets them from `createRuleTester(rule, { options })`, handed to the rule function as the `options` of the rule's entry in a config are. One call is one configuration:

```typescript
const format = createThymianFormat();
const launchCreated = addTransaction(format, createPostRequest({ path: '/launches' }), createCreatedResponse({ headers: { location: createRequiredParameter() } }));

expect(await createRuleTester(createdResponsesHaveHeader, { options: { header: 'location' } }).runLint(format)).toMatchObject([{ location: { elementId: launchCreated }, status: 'passed' }]);
expect(await createRuleTester(createdResponsesHaveHeader, { options: { header: 'etag' } }).runLint(format)).toMatchObject([{ location: { elementId: launchCreated }, status: 'failed' }]);
```

Options the rule's options schema does not accept make `createRuleTester` throw, as a config with them is rejected when it is loaded.

### Grouped rules

A rule that compares several transactions with each other (`validateGroupedCommonHttpTransactions`) is handed each group with its key and its members, and says who is at fault by the location it returns. Both readings come back per transaction, in all three contexts:

- **It returns the location of one member:** that transaction is `failed`, and the other members of the group are `passed`.
- **It returns the group key:** every member of the group is `failed`, and each of these executions carries the key as `group`.

```typescript
const launchRead = addTransaction(format, createGetRequest({ path: '/launches' }), createOkResponse({ headers: { etag: createRequiredParameter() } }));
const launchReplaced = addTransaction(format, createPutRequest({ path: '/launches' }), createOkResponse());

// A rule that groups by `url()` and returns the key of a group whose answers disagree about ETag
expect(await createRuleTester(resourcesSendEtagConsistently).runLint(format)).toMatchObject([
  { location: { elementId: launchRead }, status: 'failed', group: expect.stringContaining('/launches') },
  { location: { elementId: launchReplaced }, status: 'failed', group: expect.stringContaining('/launches') },
]);
```

The key is what the context grouped by, spelled as that context spells it: grouped by `url()`, `static` and `test` give `https://localhost:443/launches` where `analytics` gives `https://localhost/launches`. In `test` the tester sends the requests of a group together. A member the server answers outside the rule's applicability is not judged: it is `notApplicable`, with a `reason`, and the rule judges the other members.

### What comes back

A list of executions. Each one has:

| Field      | Meaning                                                                                                                                                            |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `location` | Where the engine located it. For a transaction: `{ elementType: 'edge', elementId: <transaction id>, label }`. A node location or a free string is passed through. |
| `status`   | `failed`, `passed`, `notApplicable` or `skipped`.                                                                                                                  |
| `message`  | When `failed`: the violation's message, or the rule's summary or description when it gives none.                                                                   |
| `severity` | When `failed`: the severity the rule declares.                                                                                                                     |
| `reason`   | When `skipped`: the reason the rule gave. When `notApplicable` in `test`: why the live pair is outside the rule's applicability.                                   |
| `group`    | When a grouped rule located the execution on a group and not on one member: the group key. See [Grouped rules](#grouped-rules).                                    |
| `findings` | What the rule attached to the execution, as a report carries it. Always a list; empty when the rule attached nothing.                                              |

The `label` is the readable name of the location, so a failing comparison says which transaction it is about although ids are hashes. A label the rule set itself is kept.

**Order.** Every transaction of the format, in the order it was added. A transaction the engine reported several executions on appears once per execution, in the order the engine reported them. In `analytics` an execution on the label of a recorded pair counts as reported on the transaction the pair matched: it takes that transaction's place and keeps the label as its `location`. For a trace that is the transaction its first hop matched, for an execution on the trace's label or on the label of any of its hops. The analyzer locates there what a rule returns from `validateCapturedHttpTransactions` and `validateCapturedHttpTraces`. Executions on any other location come last. With traffic handed to `analytics` the recordings come first, in traffic order, each with what the rule said in its own run, as described above.

**Where `passed` and `notApplicable` come from.** The statuses are the ones a Thymian report uses. In `test` the tester reports an execution for every transaction it sent a request for, `passed`, `skipped` and `notApplicable` included: a transaction whose response falls outside the rule's `appliesTo` is `notApplicable`, with a `reason`, as it is in `static` and `analytics`. `createRuleTester` takes them as reported and adds `notApplicable` for a transaction no request was sent for. The tester also reports a rule that applied to nothing with one execution of its own; a rule test leaves it out, since every transaction in its list already says `notApplicable`. The linter and the analyzer report only what a rule returns, which for most rules is its violations. In `static` and `analytics`, `createRuleTester` works out the rest from the `appliesTo` the rule states in its rule-context calls: a transaction inside it that the engine reported nothing on is `passed`, one outside it is `notApplicable`. Several calls count together; a transaction is applicable when any of them accepts it. `static` asks the `appliesTo` of the format, `analytics` of the recorded pair, so two recordings of one transaction can differ in it.

A rule whose applicability cannot be read from outside gets `passed` for every transaction it did not flag. That is a rule that passes only a violation condition or makes no rule-context call at all, and:

- in `static`, a rule that decides in a plain callback (`validateHttpTransactions`);
- in `analytics`, a rule that reads whole traces (`validateCapturedHttpTraces`). `validateHttpTransactions` takes a filter expression there, which `createRuleTester` reads like any other.

**Skips and findings.** A rule that returns a `rule-skip` finding for a location yields a `skipped` execution there, with the `reason` it gave. Any other finding comes back in `findings`, on a `passed` execution as much as on a `failed` one, in the shape of a report finding: `{ id, kind, title, message: { text } }`. The `id` is generated per run, so compare findings with `toMatchObject` or leave it out.

`passed` and `notApplicable` are filled in for transactions only, for a transaction no execution is about. A node or a free string appears only when the engine reports an execution on it.

<!-- FOOTER:START - Do not remove or modify this section -->

## 📚 Documentation

- **[Getting Started](https://thymian.dev/introduction/getting-started)** - Set up Thymian in minutes
- **[Documentation](https://thymian.dev)** - Comprehensive guides and API reference
- **[CLI Reference](https://thymian.dev/references/cli)** - Complete CLI command documentation
- **[HTTP Rules](https://thymian.dev/guides/http-rules/how-to-use-rules)** - Learn about HTTP conformance validation

## 🏢 Enterprise Support

Get professional consulting and dedicated support from the creators of Thymian. We offer:

- API design and governance strategies
- HTTP standards compliance auditing
- Custom plugin development
- Custom rule development
- Team training and workshops

**[Learn more about Enterprise Support](https://thymian.dev/enterprise)** | **Email: [support@thymian.dev](mailto:support@thymian.dev)**

---

<div align="center">

**Shipped with 🌱 by [qupaya](https://qupaya.com)**

</div>
<!-- FOOTER:END -->
