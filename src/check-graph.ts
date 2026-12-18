import { loadConfig } from "./config.js";
import { createCredential, createGraphClient, getGraphToken } from "./graph/client.js";
import { Directory } from "./graph/directory.js";

/**
 * Connection check: proves the certificate login works, shows which Graph permissions
 * the token actually carries, and reads users and groups from the tenant.
 */
const cfg = loadConfig();

// 1. Log in with the certificate and look inside the access token.
const token = await getGraphToken(createCredential(cfg));
const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
console.log(`Signed in as app "${claims.app_displayname}" in tenant ${claims.tid}`);
console.log(`Permissions in the token: ${(claims.roles ?? []).sort().join(", ") || "(none - grant admin consent)"}`);

// 2. Read from the directory.
const dir = new Directory(createGraphClient(cfg), cfg);
const users = await dir.findUsers("");
console.log(`\nUsers in ${cfg.TENANT_DOMAIN}:`);
for (const u of users) console.log(`  - ${u.displayName} <${u.userPrincipalName}>`);

const groups = await dir.listGroups();
console.log(`\nGroups: ${groups.map((g) => g.displayName).join(", ")}`);
