import { AppsScriptError } from "./AppsScriptError";
import { AppsScriptPostRequest } from "./AppsScriptPostRequest";
import type { RpcMetadata } from "./RpcMetadata";
import type { AppsScriptContext } from "./AppsScriptContext";
import type { AppsScriptHttpRequest } from "./AppsScriptHttpRequest";
import type { AppsScriptMiddleware } from "./AppsScriptMiddleware";
import {
  executeMiddlewareChain,
  type MiddlewareChainOutput,
  type ValidMiddlewareChain,
} from "./AppsScriptMiddlewareChain";
import type { AppsScriptHttpOutput } from "./AppsScriptResponse";
import type { StateMap } from "./AppsScriptState";

type RouteHandler<
  TRequest extends AppsScriptHttpRequest,
  TState extends StateMap,
  TGuaranteedState extends StateMap,
> = (
  request: TRequest,
  context: AppsScriptContext<TState, TGuaranteedState>,
) => AppsScriptHttpOutput;

type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

type ServiceRoute<
  TInput,
  TResult,
  TState extends StateMap,
  TGuaranteed extends StateMap,
> = {
  input: {
    parse(value: unknown): TInput extends PromiseLike<unknown> ? never : TInput;
  };
  handle: (
    input: TInput,
    context: AppsScriptContext<TState, TGuaranteed>,
    metadata: RpcMetadata | undefined,
  ) => TResult;
};

function jsonOutput(body: unknown) {
  // JSON.stringify silently drops undefined properties and converts NaN to null.
  const text = JSON.stringify(body, (_key, value) => {
    if (
      value === undefined ||
      typeof value === "function" ||
      typeof value === "symbol" ||
      (typeof value === "number" && !Number.isFinite(value))
    ) {
      throw new Error("Invalid JSON service response.");
    }
    return value;
  });
  return ContentService.createTextOutput(text).setMimeType(
    ContentService.MimeType.JSON,
  );
}

function assertSync(value: unknown) {
  if (typeof (value as { then?: unknown } | null)?.then === "function") {
    throw new Error("Route handlers and middleware must return synchronously.");
  }
}

function parseServiceInput(
  request: AppsScriptHttpRequest,
  schema: { parse(value: unknown): unknown },
) {
  try {
    if (!(request instanceof AppsScriptPostRequest)) throw new Error();
    const body = request.json();
    if (!body || typeof body !== "object" || !("input" in body))
      throw new Error();
    const metadata = "metadata" in body ? body.metadata : undefined;
    if (
      metadata !== undefined &&
      (!metadata || typeof metadata !== "object" || Array.isArray(metadata))
    ) {
      throw new Error();
    }
    const input = schema.parse(body.input);
    assertSync(input);
    return { input, metadata: metadata as RpcMetadata | undefined };
  } catch {
    throw new AppsScriptError({
      code: "INVALID_INPUT",
      message: "Invalid input",
    });
  }
}

export class AppsScriptRouter<
  TRequest extends AppsScriptHttpRequest = AppsScriptHttpRequest,
  TGuaranteedState extends StateMap = {},
  TState extends StateMap = TGuaranteedState,
  TServices = {},
> {
  /** Type-only contract for explicitly registered POST services. */
  declare readonly serviceRoutes: TServices;

  // Each handler's local state is checked when its route is registered.
  private readonly routes = new Map<
    string,
    {
      handler:
        | RouteHandler<TRequest, any, any>
        | ServiceRoute<any, any, any, any>;
      middlewares: readonly AppsScriptMiddleware<any, any>[];
    }
  >();

  public route(
    key: string,
    handler: RouteHandler<
      TRequest,
      TState & TGuaranteedState,
      TGuaranteedState
    >,
    middlewares?: undefined,
  ): this;

  public route<TMiddlewares extends readonly AppsScriptMiddleware<any, any>[]>(
    key: string,
    handler: RouteHandler<
      TRequest,
      TState & MiddlewareChainOutput<TGuaranteedState, TMiddlewares>,
      MiddlewareChainOutput<TGuaranteedState, TMiddlewares>
    >,
    middlewares: readonly [...TMiddlewares] &
      ValidMiddlewareChain<TGuaranteedState, TMiddlewares>,
  ): this;

  public route<
    TKey extends string,
    TInput,
    TResult extends JsonValue,
    TMiddlewares extends readonly AppsScriptMiddleware<any, any>[] = [],
  >(
    this: [TRequest] extends [AppsScriptPostRequest] ? this : never,
    key: TKey,
    handler: ServiceRoute<
      TInput,
      TResult,
      TState & MiddlewareChainOutput<TGuaranteedState, TMiddlewares>,
      MiddlewareChainOutput<TGuaranteedState, TMiddlewares>
    >,
    middlewares?: readonly [...TMiddlewares] &
      ValidMiddlewareChain<TGuaranteedState, TMiddlewares>,
  ): AppsScriptRouter<
    TRequest,
    TGuaranteedState,
    TState,
    TServices & Record<TKey, { input: TInput; result: TResult }>
  >;

  public route(
    key: string,
    handler:
      | RouteHandler<TRequest, any, any>
      | ServiceRoute<any, any, any, any>,
    middlewares: readonly AppsScriptMiddleware<any, any>[] = [],
  ): AppsScriptRouter<TRequest, TGuaranteedState, TState, any> {
    if (key === "") {
      throw new Error("Route key must not be empty.");
    }

    if (this.routes.has(key)) {
      throw new Error("Route key is already registered.");
    }

    this.routes.set(key, {
      handler,
      middlewares: [...middlewares],
    });

    return this;
  }

  public dispatch(
    key: string | undefined,
    request: TRequest,
    context: AppsScriptContext<TState & TGuaranteedState, TGuaranteedState>,
  ): AppsScriptHttpOutput {
    if (key === undefined || key === "") {
      throw new Error("Route key is required.");
    }

    const route = this.routes.get(key);
    if (!route) {
      throw new Error("Route key is not registered.");
    }

    const { handler, middlewares } = route;
    if (typeof handler === "function") {
      const output = executeMiddlewareChain(
        context,
        () => handler(request, context),
        middlewares,
      );
      assertSync(output);
      return output as AppsScriptHttpOutput;
    }

    try {
      // Only the handler can produce a success. Never forward raw HTTP outputs
      // from short-circuiting middleware across the service boundary.
      let success: { result: unknown } | undefined;
      const output = executeMiddlewareChain(
        context,
        () => {
          const { input, metadata } = parseServiceInput(request, handler.input);
          const result = handler.handle(input, context, metadata);
          assertSync(result);
          success = Object.freeze({ result });
          return success;
        },
        middlewares,
      );
      assertSync(output);
      if (success && output === success) return jsonOutput(success);
      if (output instanceof AppsScriptError) throw output;
      throw new AppsScriptError({
        code: "SERVICE_REJECTED",
        message: "Service request rejected",
      });
    } catch (cause) {
      const error =
        cause instanceof AppsScriptError &&
        typeof cause.code === "string" &&
        typeof cause.message === "string"
          ? { code: cause.code, message: cause.message }
          : { code: "INTERNAL_ERROR", message: "An unexpected error occurred" };
      return jsonOutput({ error });
    }
  }
}
