import { EnvironmentId } from "@orbicient/contracts";
import { type EnvironmentConnectionPhase } from "@orbicient/client-runtime/connection";

export interface SavedRemoteConnection {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly pairingUrl: string;
  readonly displayUrl: string;
  readonly httpBaseUrl: string;
  readonly wsBaseUrl: string;
  readonly bearerToken: string | null;
  readonly authenticationMethod?: "bearer" | "dpop";
}

export type RemoteClientConnectionState = EnvironmentConnectionPhase;
