import type { AppsScriptContext } from "./AppsScriptContext";
import type { AppsScriptMiddleware } from "./AppsScriptMiddleware";
import type { StateMap } from "./AppsScriptState";

export type ValidMiddlewareChain<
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

export type MiddlewareChainOutput<
  TGuaranteedState extends StateMap,
  TMiddlewares extends readonly AppsScriptMiddleware<any, any>[],
> = TMiddlewares extends readonly [
  AppsScriptMiddleware<infer _TInputState, infer TOutputState>,
  ...infer TRest extends readonly AppsScriptMiddleware<any, any>[],
]
  ? MiddlewareChainOutput<TGuaranteedState & TOutputState, TRest>
  : TGuaranteedState;

export class AppsScriptMiddlewareChain {
  public static execute<
    TState extends StateMap,
    TGuaranteedState extends StateMap,
  >(
    context: AppsScriptContext<TState, TGuaranteedState>,
    handler: () => unknown,
    middlewares: readonly AppsScriptMiddleware<any, any>[],
  ): unknown {
    let index = -1;

    const next = (currentIndex: number): unknown => {
      if (currentIndex <= index) {
        throw new Error("next() called multiple times.");
      }

      index = currentIndex;

      const middleware = middlewares[currentIndex];

      if (!middleware) {
        return handler();
      }

      return middleware(context, () => next(currentIndex + 1));
    };

    return next(0);
  }
}
