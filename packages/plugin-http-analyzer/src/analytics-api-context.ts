import {
  type AnalyzeContext,
  and,
  type CapturedTrace,
  capturedTraceToString,
  type CapturedTransaction,
  type CommonHttpRequest,
  type CommonHttpResponse,
  type CommonHttpRuleCriteria,
  constant,
  createRegExpFromOriginWildcard,
  expandHttpParticipantRoles,
  formatRequestSelector,
  getContentType,
  type GroupedCommonHttpRuleCriteria,
  type HttpFilterExpression,
  type HttpParticipantRole,
  httpParticipantRoles,
  type HttpRequest,
  httpRequestToCommonHttpRequest,
  type HttpResponse,
  httpResponseToCommonHttpResponse,
  type HttpRuleCriteria,
  httpTransactionToLabel,
  isRuleCriteria,
  locateOnGroup,
  type Logger,
  matchesOrigin,
  normalizeMediaType,
  not,
  NOT_APPLICABLE_REASONS,
  or,
  type RuleFnResult,
  type RuleViolationGroupLocation,
  type RuleViolationLocation,
  ThymianFormat,
  type ThymianHttpRequest,
  thymianRequestToOrigin,
  type ValidationFn,
} from '@thymian/core';

import type { HttpTransactionRepository } from './db/http-transaction-repository.js';

/** What the analytics context recorded while one rule ran. */
export type HttpAnalyzerRuleDiagnostics = {
  /**
   * Set when no rule-context call's `appliesTo` accepted a recorded
   * transaction, including when the rule made no call at all (ADR-0030).
   */
  notApplicable?: { reason: string };
};

function hasAny(rows: Iterable<unknown>): boolean {
  for (const _ of rows) {
    return true;
  }
  return false;
}

export interface AnalyticsApiContextOptions {
  repository: HttpTransactionRepository;
  logger: Logger;
  format: ThymianFormat;
  roles?: HttpParticipantRole[];
  skippedOrigins?: string[];
}

function legacyOptionsToObject(
  repository: HttpTransactionRepository,
  logger: Logger | undefined,
  format: ThymianFormat | undefined,
  reportOrRoles?: (() => void) | HttpParticipantRole[],
  rolesOrSkippedOrigins?: HttpParticipantRole[] | string[],
  legacySkippedOrigins?: string[],
): AnalyticsApiContextOptions {
  if (!logger || !format) {
    throw new TypeError('AnalyticsApiContext requires logger and format.');
  }

  const usesLegacyReportSignature = typeof reportOrRoles === 'function';
  const looksLikeRoleArray =
    Array.isArray(rolesOrSkippedOrigins) &&
    rolesOrSkippedOrigins.every((value) =>
      httpParticipantRoles.includes(value as HttpParticipantRole),
    );
  const roles = Array.isArray(reportOrRoles)
    ? reportOrRoles
    : usesLegacyReportSignature ||
        (reportOrRoles === undefined && looksLikeRoleArray)
      ? (rolesOrSkippedOrigins as HttpParticipantRole[] | undefined)
      : undefined;
  const skippedOrigins =
    usesLegacyReportSignature || looksLikeRoleArray
      ? legacySkippedOrigins
      : (rolesOrSkippedOrigins as string[] | undefined);

  return {
    repository,
    logger,
    format,
    roles,
    skippedOrigins,
  };
}

export class AnalyticsApiContext implements AnalyzeContext<HttpAnalyzerRuleDiagnostics> {
  readonly repository: HttpTransactionRepository;
  readonly format: ThymianFormat;
  private readonly logger: Logger;
  private readonly roles?: HttpParticipantRole[];
  private readonly skippedOrigins: string[];
  /** The `appliesTo` of every filtered call, to tell the cause of "applied to nothing". */
  private readonly calledAppliesTo: HttpFilterExpression[] = [];
  /** Whether any call's `appliesTo` accepted at least one recorded transaction. */
  private acceptedAny = false;

  constructor(options: AnalyticsApiContextOptions);
  constructor(
    repository: HttpTransactionRepository,
    logger: Logger,
    format: ThymianFormat,
    reportOrRoles?: (() => void) | HttpParticipantRole[],
    rolesOrSkippedOrigins?: HttpParticipantRole[] | string[],
    legacySkippedOrigins?: string[],
  );
  constructor(
    optionsOrRepository: AnalyticsApiContextOptions | HttpTransactionRepository,
    logger?: Logger,
    format?: ThymianFormat,
    reportOrRoles?: (() => void) | HttpParticipantRole[],
    rolesOrSkippedOrigins?: HttpParticipantRole[] | string[],
    legacySkippedOrigins?: string[],
  ) {
    const options =
      'repository' in optionsOrRepository
        ? optionsOrRepository
        : legacyOptionsToObject(
            optionsOrRepository,
            logger,
            format,
            reportOrRoles,
            rolesOrSkippedOrigins,
            legacySkippedOrigins,
          );

    const {
      repository,
      logger: contextLogger,
      format: contextFormat,
      roles,
      skippedOrigins = [],
    } = options;

    this.repository = repository;
    this.logger = contextLogger;
    this.skippedOrigins = skippedOrigins;

    if (this.skippedOrigins.length === 0) {
      this.format = contextFormat;
    } else {
      const regExps = this.skippedOrigins.map(createRegExpFromOriginWildcard);

      this.format = contextFormat.filter(
        ({ thymianReq }) =>
          !regExps.some((regExp) =>
            regExp.test(thymianRequestToOrigin(thymianReq)),
          ),
      );
    }

    if (roles) {
      this.roles = expandHttpParticipantRoles(roles);
    }

    // A recorded pair to an operation the specification does not describe is
    // not secured. An undocumented response still belongs to its operation;
    // an Undocumented Request is secured as its method and path are.
    this.repository.answerIsSecuredWith((request, response) => {
      const resolution = this.format.resolveTransaction(request, response);

      switch (resolution.kind) {
        case 'unknown-operation':
          return false;
        case 'undocumented-request':
          return this.format.requestIsSecured(resolution.requestIds[0]);
        default:
          return this.format.requestIsSecured(resolution.requestId);
      }
    });
  }

  getRuleExecutionDiagnostics(): HttpAnalyzerRuleDiagnostics {
    return this.acceptedAny
      ? {}
      : { notApplicable: { reason: this.notApplicableReason() } };
  }

  /**
   * Records that a call stated `appliesTo` and whether it accepted a recorded
   * transaction. `appliesTo` is `undefined` for a call that states none.
   */
  private record(
    appliesTo: HttpFilterExpression | undefined,
    accepted: boolean,
  ): void {
    if (appliesTo !== undefined) {
      this.calledAppliesTo.push(appliesTo);
    }
    if (accepted) {
      this.acceptedAny = true;
    }
  }

  /**
   * Records a filtered call. With a function `violatedWhen` the rows read are
   * those `appliesTo` accepted. With a filter `violatedWhen` they are only
   * those it also violated, so when none came back `appliesTo` is asked alone.
   * The one-argument positional form's filter is its `appliesTo`.
   */
  private recordFiltered(
    appliesTo: HttpFilterExpression,
    violatedWhen: unknown,
    readAny: boolean,
  ): void {
    this.record(
      appliesTo,
      readAny ||
        (typeof violatedWhen !== 'function' &&
          violatedWhen !== appliesTo &&
          !this.acceptedAny &&
          this.accepts(appliesTo)),
    );
  }

  /**
   * Whether `appliesTo` accepts a recorded transaction, with the rule's roles
   * and, unless `withSkippedOrigins` is false, the `skipOrigins` exclusion.
   */
  private accepts(
    appliesTo: HttpFilterExpression,
    withSkippedOrigins = true,
  ): boolean {
    return hasAny(
      this.repository.readTransactionsByHttpFilter(
        withSkippedOrigins ? this.addOriginsToFilter(appliesTo) : appliesTo,
        this.roles,
      ),
    );
  }

  /**
   * Why the rule applied to nothing: `skipOrigins` excluded every match when
   * one of its `appliesTo` accepts a recorded transaction without the origin
   * exclusion. Only evaluated for a rule that applied to nothing.
   */
  private notApplicableReason(): string {
    if (this.skippedOrigins.length === 0) {
      return NOT_APPLICABLE_REASONS.noTransaction;
    }

    // With no filtered call to ask, the one thing known is whether the
    // exclusion left any recorded transaction at all.
    const excluded =
      this.calledAppliesTo.length === 0
        ? hasAny(
            this.repository.readTransactionsByHttpFilter(constant(true)),
          ) &&
          !hasAny(
            this.repository.readTransactionsByHttpFilter(
              this.addOriginsToFilter(constant(true)),
            ),
          )
        : this.calledAppliesTo.some((appliesTo) =>
            this.accepts(appliesTo, false),
          );

    return excluded
      ? NOT_APPLICABLE_REASONS.skipOrigins
      : NOT_APPLICABLE_REASONS.noTransaction;
  }

  private addOriginsToFilter(
    filter: HttpFilterExpression,
  ): HttpFilterExpression {
    return this.skippedOrigins.length === 0
      ? filter
      : and(
          filter,
          not(
            or(...this.skippedOrigins.map((origin) => matchesOrigin(origin))),
          ),
        );
  }

  /**
   * Where a recorded pair lands in the specification: the matched Transaction,
   * the matched operation's request node for an Undocumented Response (no
   * label, so the report names the operation's selector, not the recorded
   * URL), the first request node of its method and path for an Undocumented
   * Request (labelled with that node's method and path and the observed media
   * type, since no selector spells what was sent), or the recorded pair's
   * label for an unknown operation. A pair the format cannot be asked about (a
   * duplicated Content-Type, an origin that is no URL) keeps its label too:
   * where a result is shown must not end the run.
   */
  private locate(
    request: HttpRequest,
    response: HttpResponse,
    label: string,
  ): RuleViolationLocation {
    let resolution: ReturnType<ThymianFormat['resolveTransaction']>;

    try {
      resolution = this.format.resolveTransaction(request, response);
    } catch (error) {
      this.logger.debug(
        `Cannot match "${label}" to a transaction, locating it by its label: ${String(error)}`,
      );
      return label;
    }

    switch (resolution.kind) {
      case 'matched':
        return {
          elementType: 'edge',
          elementId: resolution.transactionId,
          label,
        };
      case 'undocumented-response':
        return { elementType: 'node', elementId: resolution.requestId };
      case 'undocumented-request':
        return {
          elementType: 'node',
          elementId: resolution.requestIds[0],
          label: this.undocumentedRequestLabel(
            request,
            resolution.requestIds[0],
          ),
        };
      case 'unknown-operation':
        return label;
    }
  }

  /**
   * The request half of a selector from the request node's method and path
   * and the Media Type the request was sent with: `POST /users/{id}
   * (text/plain)`, or `POST /users/{id} (none)` without a `Content-Type`.
   */
  private undocumentedRequestLabel(
    request: HttpRequest,
    requestId: string,
  ): string {
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- resolveTransaction only names request nodes of the format
    const operation = this.format.getNode<ThymianHttpRequest>(requestId)!;
    const contentType = getContentType(request.headers);
    const mediaType = normalizeMediaType(contentType) || contentType.trim();

    return mediaType
      ? formatRequestSelector({ ...operation, mediaType })
      : `${formatRequestSelector({ ...operation, mediaType: '' })} (none)`;
  }

  validateCommonHttpTransactions(
    criteria: CommonHttpRuleCriteria,
  ): RuleFnResult[];
  validateCommonHttpTransactions(
    filter: HttpFilterExpression,
    validate?:
      | ValidationFn<
          [CommonHttpRequest, CommonHttpResponse, RuleViolationLocation]
        >
      | HttpFilterExpression,
  ): RuleFnResult[];
  validateCommonHttpTransactions(
    appliesToOrCriteria: HttpFilterExpression | CommonHttpRuleCriteria,
    violatedWhenArg?:
      | ValidationFn<
          [CommonHttpRequest, CommonHttpResponse, RuleViolationLocation]
        >
      | HttpFilterExpression,
  ): RuleFnResult[] {
    // Recorded pairs are the observation, so the named form evaluates exactly
    // like the positional one: SQL selects by `appliesTo` before validation.
    const [appliesTo, violatedWhen] = isRuleCriteria(appliesToOrCriteria)
      ? [appliesToOrCriteria.appliesTo, appliesToOrCriteria.violatedWhen]
      : [appliesToOrCriteria, violatedWhenArg ?? appliesToOrCriteria];

    let finalFilter!: HttpFilterExpression;
    let validateFn!: ValidationFn<
      [CommonHttpRequest, CommonHttpResponse, RuleViolationLocation]
    >;

    if (typeof violatedWhen === 'function') {
      finalFilter = appliesTo;
      validateFn = violatedWhen;
    } else {
      finalFilter = and(appliesTo, violatedWhen);
      validateFn = (req, res, location) => [
        { location, violation: {}, findings: [] },
      ];
    }

    finalFilter = this.addOriginsToFilter(finalFilter);

    const results: RuleFnResult[] = [];

    let readAny = false;

    for (const {
      request,
      response,
    } of this.repository.readTransactionsByHttpFilter(
      finalFilter,
      this.roles,
    )) {
      readAny = true;
      const label = httpTransactionToLabel(request.data, response.data);
      results.push(
        ...validateFn(
          httpRequestToCommonHttpRequest(request.data, {
            label,
            logger: this.logger,
          }),
          httpResponseToCommonHttpResponse(response.data, {
            label,
            logger: this.logger,
          }),
          this.locate(request.data, response.data, label),
        ),
      );
    }

    this.recordFiltered(appliesTo, violatedWhen, readAny);

    return results;
  }

  validateGroupedCommonHttpTransactions(
    criteria: GroupedCommonHttpRuleCriteria,
  ): RuleFnResult<RuleViolationLocation | RuleViolationGroupLocation>[];
  validateGroupedCommonHttpTransactions(
    filter: HttpFilterExpression,
    groupBy: HttpFilterExpression,
    validationFn: ValidationFn<
      [string, [CommonHttpRequest, CommonHttpResponse, RuleViolationLocation][]]
    >,
  ): RuleFnResult<RuleViolationLocation | RuleViolationGroupLocation>[];
  validateGroupedCommonHttpTransactions(
    appliesToOrCriteria: HttpFilterExpression | GroupedCommonHttpRuleCriteria,
    groupByArg?: HttpFilterExpression,
    violatedWhenArg?: ValidationFn<
      [string, [CommonHttpRequest, CommonHttpResponse, RuleViolationLocation][]]
    >,
  ): RuleFnResult<RuleViolationLocation | RuleViolationGroupLocation>[] {
    const [appliesTo, groupBy, violatedWhen] = isRuleCriteria(
      appliesToOrCriteria,
    )
      ? [
          appliesToOrCriteria.appliesTo,
          appliesToOrCriteria.groupBy,
          appliesToOrCriteria.violatedWhen,
        ]
      : // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        [appliesToOrCriteria, groupByArg!, violatedWhenArg!];

    const results: RuleFnResult<
      RuleViolationLocation | RuleViolationGroupLocation
    >[] = [];
    const finalFilter = this.addOriginsToFilter(appliesTo);

    const groups = this.repository.readAndGroupTransactionsByHttpFilter(
      finalFilter,
      groupBy,
      this.roles,
    );

    let groupedAny = false;

    for (const [key, transactions] of groups) {
      groupedAny = true;
      const members = transactions.map(
        (t): [CommonHttpRequest, CommonHttpResponse, RuleViolationLocation] => {
          const label = httpTransactionToLabel(t.request.data, t.response.data);

          return [
            httpRequestToCommonHttpRequest(t.request.data, {
              label,
              logger: this.logger,
            }),
            httpResponseToCommonHttpResponse(t.response.data, {
              label,
              logger: this.logger,
            }),
            this.locate(t.request.data, t.response.data, label),
          ];
        },
      );

      results.push(
        ...locateOnGroup(
          violatedWhen(key, members),
          key,
          members.map(([, , location]) => location),
        ),
      );
    }

    this.record(appliesTo, groupedAny);

    return results;
  }

  validateHttpTransactions(criteria: HttpRuleCriteria): RuleFnResult[];
  validateHttpTransactions(
    filter: HttpFilterExpression,
    validation?:
      | ValidationFn<[HttpRequest, HttpResponse, RuleViolationLocation]>
      | HttpFilterExpression,
  ): RuleFnResult[];
  validateHttpTransactions(
    appliesToOrCriteria: HttpFilterExpression | HttpRuleCriteria,
    violatedWhenArg?:
      | ValidationFn<[HttpRequest, HttpResponse, RuleViolationLocation]>
      | HttpFilterExpression,
  ): RuleFnResult[] {
    const [appliesTo, violatedWhen] = isRuleCriteria(appliesToOrCriteria)
      ? [appliesToOrCriteria.appliesTo, appliesToOrCriteria.violatedWhen]
      : [appliesToOrCriteria, violatedWhenArg ?? appliesToOrCriteria];

    let finalFilter!: HttpFilterExpression;
    let validateFn!: ValidationFn<
      [HttpRequest, HttpResponse, RuleViolationLocation]
    >;

    if (typeof violatedWhen === 'function') {
      finalFilter = appliesTo;
      validateFn = violatedWhen;
    } else {
      finalFilter = and(appliesTo, violatedWhen);
      validateFn = (req, res, location) => [
        { location, violation: {}, findings: [] },
      ];
    }

    finalFilter = this.addOriginsToFilter(finalFilter);

    const results: RuleFnResult[] = [];

    let readAny = false;

    for (const {
      request,
      response,
    } of this.repository.readTransactionsByHttpFilter(
      finalFilter,
      this.roles,
    )) {
      readAny = true;
      const location = this.locate(
        request.data,
        response.data,
        httpTransactionToLabel(request.data, response.data),
      );

      results.push(...validateFn(request.data, response.data, location));
    }

    this.recordFiltered(appliesTo, violatedWhen, readAny);

    return results;
  }

  validateCapturedHttpTransactions(
    filter: HttpFilterExpression,
    validate: ValidationFn<[CapturedTransaction, string]>,
  ): Promise<RuleFnResult[]> | RuleFnResult[] {
    const finalFilter = this.addOriginsToFilter(filter);

    const results: RuleFnResult[] = [];
    let readAny = false;

    for (const transaction of this.repository.readTransactionsByHttpFilter(
      finalFilter,
      this.roles,
    )) {
      readAny = true;
      const location = httpTransactionToLabel(
        transaction.request.data,
        transaction.response.data,
      );

      results.push(...validate(transaction, location));
    }

    this.record(filter, readAny);

    return results;
  }

  validateCapturedHttpTraces(
    validate: ValidationFn<[CapturedTrace, string]>,
  ): RuleFnResult[] {
    const results: RuleFnResult[] = [];

    // A trace call states no `appliesTo`: a trace to judge stands in for it.
    let tracedAny = false;

    for (const trace of this.repository.readAllHttpTraces()) {
      tracedAny = true;
      const location = capturedTraceToString(trace);
      results.push(...validate(trace, location));
    }

    this.record(undefined, tracedAny);

    return results;
  }
}
