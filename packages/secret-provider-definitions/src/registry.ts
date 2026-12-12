import { makeSecretProviderDefinitionRegistry } from "@orbicient/secret-provider-core/shared/definition";
import * as OnePassword from "@orbicient/secret-provider-onepassword/shared/definition";

export const builtInSecretProviderDefinitions = makeSecretProviderDefinitionRegistry([
  OnePassword.definition,
]);
