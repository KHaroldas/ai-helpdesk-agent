import { ClientCertificateCredential } from "@azure/identity";
import { Client } from "@microsoft/microsoft-graph-client";
import type { Config } from "../config.js";

const GRAPH_SCOPE = "https://graph.microsoft.com/.default";

/**
 * Creates an authenticated Microsoft Graph client.
 *
 * The agent signs in as itself (the "helpdesk-agent" app registration in Entra), not as a person.
 * It proves its identity with a certificate: the private key signs a short assertion, and Entra
 * checks the signature against the public certificate uploaded to the app registration.
 * No reusable secret is ever sent or stored in config. What the app may do is decided only by
 * the application permissions granted (with admin consent) in Entra.
 */
export function createCredential(cfg: Config): ClientCertificateCredential {
  return new ClientCertificateCredential(cfg.TENANT_ID, cfg.CLIENT_ID, { certificatePath: cfg.CERT_PATH });
}

export async function getGraphToken(credential: ClientCertificateCredential): Promise<string> {
  const token = await credential.getToken(GRAPH_SCOPE);
  if (!token) throw new Error("Could not get an access token from Entra ID");
  return token.token;
}

export function createGraphClient(cfg: Config): Client {
  const credential = createCredential(cfg);
  return Client.initWithMiddleware({
    authProvider: { getAccessToken: () => getGraphToken(credential) },
  });
}
