import { AppsScriptError, serializeRpcError } from "./AppsScriptError";
import type { RpcMetadata } from "./RpcMetadata";
import { AppsScriptContext } from "./AppsScriptContext";
import { AppsScriptHttpRequest } from "./AppsScriptHttpRequest";
import type { AppsScriptInvocation } from "./AppsScriptInvocation";
import type { AppsScriptMiddleware } from "./AppsScriptMiddleware";
import { AppsScriptPostRequest } from "./AppsScriptPostRequest";
import { AppsScriptResponse } from "./AppsScriptResponse";
import type { StateMap } from "./AppsScriptState";
import { AppsScriptState } from "./AppsScriptState";

type DoGetHandler<
  TState extends StateMap,
  TGuaranteedState extends StateMap,
> = (
  request: AppsScriptHttpRequest,
  context: AppsScriptContext<TState, TGuaranteedState>,
) => GoogleAppsScript.Content.TextOutput | GoogleAppsScript.HTML.HtmlOutput;

type DoPostHandler<
  TState extends StateMap,
  TGuaranteedState extends StateMap,
> = (
  request: AppsScriptPostRequest,
  context: AppsScriptContext<TState, TGuaranteedState>,
) => GoogleAppsScript.Content.TextOutput | GoogleAppsScript.HTML.HtmlOutput;

type RpcHandler = (...args: any[]) => any;
type RpcMap = Record<string, RpcHandler>;

type ValidMiddlewareChain<
  TGuaranteedState extends StateMap,
  TMiddlewares extends readonly AppsScriptMiddleware<any, any>[],
> = TMiddlewares extends readonly [
  infer TMiddleware extends AppsScriptMiddleware<any, any>,
  ...infer TRest extends readonly AppsScriptMiddleware<any, any>[],
]
  ? TMiddleware extends AppsScriptMiddleware<infer TInputState, infer TOutputState>
    ? TGuaranteedState extends TInputState
      ? readonly [
          TMiddleware,
          ...ValidMiddlewareChain<TGuaranteedState & TOutputState, TRest>,
        ]
      : never
    : never
  : readonly [];

type MiddlewareChainOutput<
  TGuaranteedState extends StateMap,
  TMiddlewares extends readonly AppsScriptMiddleware<any, any>[],
> = TMiddlewares extends readonly [
  AppsScriptMiddleware<infer _TInputState, infer TOutputState>,
  ...infer TRest extends readonly AppsScriptMiddleware<any, any>[],
]
  ? MiddlewareChainOutput<TGuaranteedState & TOutputState, TRest>
  : TGuaranteedState;

type RpcInput<THandler extends RpcHandler> =
  Parameters<THandler> extends []
    ? undefined
    : Parameters<THandler> extends [infer TInput, ...unknown[]]
      ? TInput extends undefined
        ? undefined
        : TInput
      : never;

type ValidRpcHandler<THandler extends RpcHandler, TContext> =
  Parameters<THandler> extends []
    ? THandler
    : Parameters<THandler> extends [infer TInput]
      ? TInput extends object
        ? THandler
        : never
      : Parameters<THandler> extends [infer TInput, infer THandlerContext]
        ? TContext extends THandlerContext
          ? TInput extends object | undefined
            ? THandler
            : never
          : never
        : never;

type ValidRpcHandlers<THandlers extends RpcMap, TContext> = {
  [K in keyof THandlers]: ValidRpcHandler<THandlers[K], TContext>;
};

function redactRpcErrorText(text: string): string {
  return text
    // Unquoted Authorization values can include spaces and comma-separated parameters.
    .replace(
      /\b(authorization["']?[ \t]*[:=][ \t]*)(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\r\n]+)/gi,
      "$1[REDACTED]",
    )
    .replace(
      /\b((?:[\w-]*(?:token|secret)|password|api[-_]?key)["']?[ \t]*[:=][ \t]*)(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|(?:Bearer[ \t]+)?[^\s"',;&}]+)/gi,
      "$1[REDACTED]",
    )
    .replace(/\bBearer[ \t]+[^\s"',;]+/gi, "Bearer [REDACTED]")
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/g, "[REDACTED]");
}

function logUnexpectedRpcError(name: string, cause: unknown): void {
  try {
    if (cause instanceof AppsScriptError) {
      return;
    }

    const prefix = `[gasboost] RPC ${JSON.stringify(redactRpcErrorText(name))} failed`;
    if (!(cause instanceof Error)) {
      const type = cause === null ? "null" : typeof cause;
      console.error(`${prefix}: non-Error throw (${type})`);
      return;
    }

    const type = cause.name === "Error" ? cause.constructor.name : cause.name;
    const summary = redactRpcErrorText(`${type}: ${cause.message}`);
    // V8 prefixes the stack with the exception message. Keep its frames only.
    const stack = cause.stack;
    const frames =
      typeof stack === "string"
        ? stack.split(/\r?\n/).filter((line) => /^\s*at /.test(line))
        : [];
    console.error(
      [`${prefix}: ${summary}`, ...frames.map(redactRpcErrorText)].join("\n"),
    );
  } catch {
    // A throwing Error accessor or console must not replace the RPC response.
  }
}

export type AppsScriptDescription = {
  readonly hasGet: boolean;
  readonly hasPost: boolean;
  readonly calls: readonly string[];
};

export class AppsScript<
  TState extends StateMap = {},
  TFunctions extends RpcMap = {},
  TGuaranteedState extends StateMap = {},
> {
  // Route-local state is checked at registration and erased for shared dispatch.
  private doGetHandler: DoGetHandler<any, any> | null = null;
  private doPostHandler: DoPostHandler<any, any> | null = null;

  private functions: Record<string, RpcHandler> = {};

  private middlewares: AppsScriptMiddleware<any, any>[] = [];

  private doGetMiddlewares: AppsScriptMiddleware<any, any>[] = [];
  private doPostMiddlewares: AppsScriptMiddleware<any, any>[] = [];

  private functionMiddlewares: Record<
    string,
    AppsScriptMiddleware<any, any>[]
  > = {};

  public get(
    handler: DoGetHandler<TState, TGuaranteedState>,
    middlewares?: undefined,
  ): this;

  public get<
    TMiddlewares extends readonly AppsScriptMiddleware<any, any>[],
  >(
    handler: DoGetHandler<
      TState & MiddlewareChainOutput<TGuaranteedState, TMiddlewares>,
      MiddlewareChainOutput<TGuaranteedState, TMiddlewares>
    >,
    middlewares: readonly [...TMiddlewares] &
      ValidMiddlewareChain<TGuaranteedState, TMiddlewares>,
  ): this;

  public get(
    handler: DoGetHandler<any, any>,
    middlewares: readonly AppsScriptMiddleware<any, any>[] = [],
  ): this {
    this.doGetHandler = handler;
    this.doGetMiddlewares = [...this.middlewares, ...middlewares];

    (globalThis as Record<string, unknown>).doGet = (
      event: GoogleAppsScript.Events.AppsScriptHttpRequestEvent,
    ) => this.callGet(event);

    return this;
  }

  public post(
    handler: DoPostHandler<TState, TGuaranteedState>,
    middlewares?: undefined,
  ): this;

  public post<
    TMiddlewares extends readonly AppsScriptMiddleware<any, any>[],
  >(
    handler: DoPostHandler<
      TState & MiddlewareChainOutput<TGuaranteedState, TMiddlewares>,
      MiddlewareChainOutput<TGuaranteedState, TMiddlewares>
    >,
    middlewares: readonly [...TMiddlewares] &
      ValidMiddlewareChain<TGuaranteedState, TMiddlewares>,
  ): this;

  public post(
    handler: DoPostHandler<any, any>,
    middlewares: readonly AppsScriptMiddleware<any, any>[] = [],
  ): this {
    this.doPostHandler = handler;
    this.doPostMiddlewares = [...this.middlewares, ...middlewares];

    (globalThis as Record<string, unknown>).doPost = (
      event: GoogleAppsScript.Events.DoPost,
    ) => this.callPost(event);

    return this;
  }

  public call<TName extends string, TResult>(
    name: TName,
    handler: (
      input: undefined,
      context: AppsScriptContext<TState, TGuaranteedState>,
    ) => TResult,
  ): AppsScript<
    TState,
    TFunctions & Record<TName, () => TResult>,
    TGuaranteedState
  >;

  public call<
    TName extends string,
    TResult,
    TMiddlewares extends readonly AppsScriptMiddleware<any, any>[],
  >(
    name: TName,
    handler: (
      input: undefined,
      context: AppsScriptContext<
        TState & MiddlewareChainOutput<TGuaranteedState, TMiddlewares>,
        MiddlewareChainOutput<TGuaranteedState, TMiddlewares>
      >,
    ) => TResult,
    middlewares: readonly [...TMiddlewares] &
      ValidMiddlewareChain<TGuaranteedState, TMiddlewares>,
  ): AppsScript<
    TState,
    TFunctions & Record<TName, () => TResult>,
    TGuaranteedState
  >;

  public call<TName extends string, TInput extends object, TResult>(
    name: TName,
    handler: (
      input: TInput,
      context: AppsScriptContext<TState, TGuaranteedState>,
    ) => TResult,
  ): AppsScript<
    TState,
    TFunctions & Record<TName, (input: TInput) => TResult>,
    TGuaranteedState
  >;

  public call<
    TName extends string,
    TInput extends object,
    TResult,
    TMiddlewares extends readonly AppsScriptMiddleware<any, any>[],
  >(
    name: TName,
    handler: (
      input: TInput,
      context: AppsScriptContext<
        TState & MiddlewareChainOutput<TGuaranteedState, TMiddlewares>,
        MiddlewareChainOutput<TGuaranteedState, TMiddlewares>
      >,
    ) => TResult,
    middlewares: readonly [...TMiddlewares] &
      ValidMiddlewareChain<TGuaranteedState, TMiddlewares>,
  ): AppsScript<
    TState,
    TFunctions & Record<TName, (input: TInput) => TResult>,
    TGuaranteedState
  >;

  public call(
    name: string,
    handler: RpcHandler,
    middlewares: readonly AppsScriptMiddleware<any, any>[] = [],
  ): AppsScript<TState, TFunctions, TGuaranteedState> {
    this.register(name, handler, middlewares);

    return this;
  }

  public callGet(event: GoogleAppsScript.Events.AppsScriptHttpRequestEvent) {
    if (!this.doGetHandler) {
      throw new Error("No GET handler registered.");
    }

    const request = new AppsScriptHttpRequest(event);

    return this.execute(
      {
        type: "get",
        request,
      },
      (context) => this.doGetHandler!(request, context),
      this.doGetMiddlewares,
    );
  }

  public callPost(event: GoogleAppsScript.Events.DoPost) {
    if (!this.doPostHandler) {
      throw new Error("No POST handler registered.");
    }

    const request = new AppsScriptPostRequest(event);

    return this.execute(
      {
        type: "post",
        request,
      },
      (context) => this.doPostHandler!(request, context),
      this.doPostMiddlewares,
    );
  }

  public async dispatch(name: string, input?: unknown, metadata?: RpcMetadata) {
    try {
      const handler = this.functions[name];

      if (!handler) {
        throw new Error(`Function ${name} is not registered.`);
      }

      const middlewares = this.functionMiddlewares[name] ?? [];

      const result = await this.execute(
        {
          type: "call",
          name,
          input,
          ...(metadata === undefined ? {} : { metadata }),
        },
        (context) => handler(input, context),
        middlewares,
      );

      return new AppsScriptResponse(result);
    } catch (cause) {
      logUnexpectedRpcError(name, cause);
      throw serializeRpcError(cause);
    }
  }

  public use(
    middleware: AppsScriptMiddleware<TGuaranteedState, TGuaranteedState>,
  ): this;

  public use<TInputState extends StateMap, TOutputState extends TInputState>(
    middleware: TGuaranteedState extends TInputState
      ? AppsScriptMiddleware<TInputState, TOutputState>
      : never,
  ): AppsScript<
    TState & TOutputState,
    TFunctions,
    TGuaranteedState & TOutputState
  >;

  public use(
    middleware: AppsScriptMiddleware<any, any>,
  ): AppsScript<TState, TFunctions, TGuaranteedState> {
    this.middlewares.push(middleware);

    return this;
  }

  public calls<THandlers extends RpcMap>(
    handlers: THandlers &
      ValidRpcHandlers<THandlers, AppsScriptContext<TState, TGuaranteedState>>,
  ): AppsScript<TState, TFunctions & THandlers, TGuaranteedState> {
    for (const [name, handler] of Object.entries(handlers)) {
      this.register(name, handler);
    }

    return this as AppsScript<TState, TFunctions & THandlers, TGuaranteedState>;
  }

  public describe(): AppsScriptDescription {
    return {
      hasGet: this.doGetHandler !== null,
      hasPost: this.doPostHandler !== null,
      calls: Object.keys(this.functions),
    };
  }

  private register(
    name: string,
    handler: RpcHandler,
    middlewares: readonly AppsScriptMiddleware<any, any>[] = [],
  ): void {
    if (this.functions[name]) {
      throw new Error(`Function ${name} is already registered.`);
    }

    this.functions[name] = handler;
    this.functionMiddlewares[name] = [...this.middlewares, ...middlewares];

    (globalThis as Record<string, unknown>)[name] = (
      input?: unknown,
      metadata?: RpcMetadata,
    ) => this.dispatch(name, input, metadata);
  }

  private execute<TResult>(
    invocation: AppsScriptInvocation,
    handler: (context: AppsScriptContext<TState, TGuaranteedState>) => TResult,
    middlewares: AppsScriptMiddleware<any, any>[],
  ): TResult {
    const state = new AppsScriptState<TState, TGuaranteedState>();

    const context = new AppsScriptContext<TState, TGuaranteedState>(
      state,
      invocation,
    );

    let index = -1;

    const next = (currentIndex: number): TResult => {
      if (currentIndex <= index) {
        throw new Error("next() called multiple times.");
      }

      index = currentIndex;

      const middleware = middlewares[currentIndex];

      if (!middleware) {
        return handler(context);
      }

      return middleware(context, () => next(currentIndex + 1)) as TResult;
    };

    return next(0);
  }
}

type JsonParsed<T> = T extends Date
  ? string
  : T extends readonly (infer U)[]
    ? JsonParsed<U>[]
    : T extends object
      ? {
          [K in keyof T]: JsonParsed<T[K]>;
        }
      : T;

export type InferAppsScript<T> =
  T extends AppsScript<infer _TState, infer TFunctions, infer _TGuaranteedState>
    ? {
        [K in keyof TFunctions]: {
          input: RpcInput<TFunctions[K]>;
          result: JsonParsed<Awaited<ReturnType<TFunctions[K]>>>;
        };
      }
    : never;
