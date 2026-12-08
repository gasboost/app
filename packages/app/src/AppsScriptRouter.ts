import type { AppsScriptContext } from "./AppsScriptContext";
import type { AppsScriptHttpRequest } from "./AppsScriptHttpRequest";
import type { AppsScriptMiddleware } from "./AppsScriptMiddleware";
import {
  AppsScriptMiddlewareChain,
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

export class AppsScriptRouter<
  TRequest extends AppsScriptHttpRequest = AppsScriptHttpRequest,
  TGuaranteedState extends StateMap = {},
  TState extends StateMap = TGuaranteedState,
> {
  // Each handler's local state is checked when its route is registered.
  private readonly routes = new Map<
    string,
    {
      handler: RouteHandler<TRequest, any, any>;
      middlewares: readonly AppsScriptMiddleware<any, any>[];
    }
  >();

  public route(
    key: string,
    handler: RouteHandler<TRequest, TState & TGuaranteedState, TGuaranteedState>,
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

  public route(
    key: string,
    handler: RouteHandler<TRequest, any, any>,
    middlewares: readonly AppsScriptMiddleware<any, any>[] = [],
  ): this {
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

    const output = AppsScriptMiddlewareChain.execute(
      context,
      () => route.handler(request, context),
      route.middlewares,
    );

    if (typeof (output as { then?: unknown } | null)?.then === "function") {
      throw new Error("Route handlers and middleware must return synchronously.");
    }

    return output as AppsScriptHttpOutput;
  }
}
