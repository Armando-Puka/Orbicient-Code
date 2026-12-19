// T3 defines this signer in its hosted-relay client, which Orbicient leaves out. The HTTP helpers
// still ask for it optionally, so it lives here; nothing in Orbicient provides it.
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as HttpMethod from "effect/http/HttpMethod";
import * as Schema from "effect/Schema";

export interface DpopProofInput {
  readonly method: HttpMethod.HttpMethod;
  readonly url: string;
  readonly accessToken?: string;
}

export class DpopKeyLoadError extends Schema.TaggedError<DpopKeyLoadError>()("DpopKeyLoadError", {
  keyStore: Schema.Literals(["expo-secure-store", "indexed-db"]),
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "Could not load the DPoP proof key.";
  }
}

export class DpopProofCreationError extends Schema.TaggedError<DpopProofCreationError>()(
  "DpopProofCreationError",
  {
    method: Schema.String,
    url: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Could not create the DPoP proof for ${this.method} ${this.url}.`;
  }
}

export class DpopSigner extends Context.Service<
  DpopSigner,
  {
    readonly thumbprint: Effect.Effect<string, DpopKeyLoadError>;
    readonly createProof: (input: DpopProofInput) => Effect.Effect<string, DpopProofCreationError>;
  }
>()("@t3tools/client-runtime/connection/dpopSigner") {}
