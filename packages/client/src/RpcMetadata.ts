export type RpcMetadata = Record<string, unknown>;
export type SyncMetadataProvider = () => RpcMetadata | undefined;
export type MetadataProvider = () =>
  | RpcMetadata
  | undefined
  | Promise<RpcMetadata | undefined>;

export interface RpcCallOptions {
  metadata?: RpcMetadata;
  /** Local Job display name. Defaults to the RPC method name. */
  label?: string;
}

/** Shallow merge in provider order; per-call namespaces take precedence. */
export function resolveMetadata(
  providers: readonly MetadataProvider[],
  perCall?: RpcMetadata,
): RpcMetadata | undefined | Promise<RpcMetadata | undefined> {
  let metadata: RpcMetadata | undefined;
  for (let i = 0; i < providers.length; i++) {
    const value = providers[i]();
    if (value instanceof Promise) {
      return (async () => {
        let resolved = await value;
        if (resolved !== undefined) metadata = { ...metadata, ...resolved };
        for (let j = i + 1; j < providers.length; j++) {
          resolved = await providers[j]();
          if (resolved !== undefined) metadata = { ...metadata, ...resolved };
        }
        if (perCall !== undefined) metadata = { ...metadata, ...perCall };
        return metadata;
      })();
    }
    if (value !== undefined) metadata = { ...metadata, ...value };
  }
  if (perCall !== undefined) metadata = { ...metadata, ...perCall };
  return metadata;
}

/** The GAS service client has a synchronous call contract. */
export function resolveSyncMetadata(
  providers: readonly SyncMetadataProvider[],
): RpcMetadata | undefined {
  let metadata: RpcMetadata | undefined;
  for (const provider of providers) {
    const value = provider();
    if (value instanceof Promise) {
      throw new TypeError("MicroServiceClient metadata providers must be synchronous.");
    }
    if (value !== undefined) metadata = { ...metadata, ...value };
  }
  return metadata;
}
