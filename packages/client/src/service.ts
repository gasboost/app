/// <reference types="google-apps-script" />

import { AppsScriptRpcError } from "./AppsScriptRpcError";
import { resolveSyncMetadata, type SyncMetadataProvider } from "./RpcMetadata";

export { AppsScriptRpcError };
export type { MetadataProvider, RpcMetadata, SyncMetadataProvider } from "./RpcMetadata";

export interface MicroServiceClientOptions {
  url: string;
  /** Query parameter containing the route key. Defaults to "path". */
  queryPath?: string;
  metadataProviders?: readonly SyncMetadataProvider[];
}

type ServiceRouter = {
  readonly serviceRoutes: Record<string, { input: unknown; result: unknown }>;
};

function decodeResponse(text: string): unknown {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    // Never include the response body (e.g. a Google login page) in an error.
  }
  if (body && typeof body === "object") {
    if ("result" in body && !("error" in body)) return body.result;
    if ("error" in body && !("result" in body)) {
      const error = body.error;
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        typeof error.code === "string" &&
        "message" in error &&
        typeof error.message === "string"
      ) {
        throw new AppsScriptRpcError({
          code: error.code,
          message: error.message,
        });
      }
    }
  }
  throw new AppsScriptRpcError({
    code: "INVALID_RESPONSE",
    message: "Invalid service response",
  });
}

export class MicroServiceClient<TRouter extends ServiceRouter> {
  private readonly prefix: string;
  private readonly providers: readonly SyncMetadataProvider[];

  constructor({
    url,
    queryPath = "path",
    metadataProviders = [],
  }: MicroServiceClientOptions) {
    if (!/^https:\/\/[^?#]+$/.test(url) || !queryPath) {
      throw new Error(
        "Expected an HTTPS service URL without query or fragment and a non-empty query key.",
      );
    }
    this.prefix = url + "?" + encodeURIComponent(queryPath) + "=";
    this.providers = [...metadataProviders];
  }

  public call<K extends keyof TRouter["serviceRoutes"] & string>(
    key: K,
    input: TRouter["serviceRoutes"][K]["input"],
  ): TRouter["serviceRoutes"][K]["result"] {
    let text: string;
    try {
      const metadata = resolveSyncMetadata(this.providers);
      const response = UrlFetchApp.fetch(
        this.prefix + encodeURIComponent(key),
        {
          method: "post",
          contentType: "application/json",
          payload: JSON.stringify({ input, metadata }),
          followRedirects: true,
          muteHttpExceptions: true,
        },
      );
      const status = response.getResponseCode();
      if (status < 200 || status >= 300) throw new Error();
      text = response.getContentText();
    } catch {
      throw new AppsScriptRpcError({
        code: "TRANSPORT_ERROR",
        message: "Service request failed",
      });
    }
    return decodeResponse(text);
  }
}
