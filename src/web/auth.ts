import { readFileSync } from "node:fs";
import { X509Certificate } from "node:crypto";
import { ConfidentialClientApplication, CryptoProvider } from "@azure/msal-node";
import type { NextFunction, Request, Response, Router } from "express";
import express from "express";
import "express-session";
import type { Config } from "../config.js";

/**
 * Operator sign-in with Microsoft Entra ID (OpenID Connect, authorization code flow + PKCE).
 *
 * - A separate app registration ("helpdesk-dashboard") is used ONLY to sign people in.
 *   It has no Graph permissions; the agent's own app does the directory work.
 * - Only users holding the app role OPERATOR_ROLE (assigned through the "Helpdesk Operators"
 *   group) get in. Everyone else is refused, even with a valid company account.
 * - The dashboard app proves its identity with a certificate, like the agent.
 */
export interface Operator {
  name: string;
  username: string;
  roles: string[];
}

declare module "express-session" {
  interface SessionData {
    operator?: Operator;
    auth?: { state: string; verifier: string };
  }
}

export type AuthMiddleware = (req: Request, res: Response, next: NextFunction) => void;

/** Reads a PEM file that holds both the private key and the certificate. */
function loadCertificate(path: string) {
  const pem = readFileSync(path, "utf8");
  const privateKey = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]+?-----END [A-Z ]*PRIVATE KEY-----/.exec(pem)?.[0];
  const cert = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/.exec(pem)?.[0];
  if (!privateKey || !cert) throw new Error(`${path} must contain a private key and a certificate`);
  const thumbprintSha256 = new X509Certificate(cert).fingerprint256.replace(/:/g, "");
  return { privateKey, thumbprintSha256 };
}

export function entraAuth(cfg: Config, baseUrl: string): { routes: Router; requireOperator: AuthMiddleware } {
  if (!cfg.DASHBOARD_CLIENT_ID || !cfg.DASHBOARD_CERT_PATH) {
    throw new Error("Set DASHBOARD_CLIENT_ID and DASHBOARD_CERT_PATH in .env to enable dashboard sign-in");
  }
  const msal = new ConfidentialClientApplication({
    auth: {
      clientId: cfg.DASHBOARD_CLIENT_ID,
      authority: `https://login.microsoftonline.com/${cfg.TENANT_ID}`, // single tenant: only this company's accounts
      clientCertificate: loadCertificate(cfg.DASHBOARD_CERT_PATH),
    },
  });
  const crypto = new CryptoProvider();
  const redirectUri = `${baseUrl}/auth/callback`;
  const scopes = ["openid", "profile"];

  const routes = express.Router();

  routes.get("/auth/login", async (req, res, next) => {
    try {
      // state = protection against forged callbacks; PKCE verifier = the code is useless if intercepted
      const { verifier, challenge } = await crypto.generatePkceCodes();
      const state = crypto.createNewGuid();
      req.session.auth = { state, verifier };
      const url = await msal.getAuthCodeUrl({ scopes, redirectUri, state, codeChallenge: challenge, codeChallengeMethod: "S256", prompt: "select_account" });
      res.redirect(url);
    } catch (e) {
      next(e);
    }
  });

  routes.get("/auth/callback", async (req, res, next) => {
    try {
      const pending = req.session.auth;
      delete req.session.auth;
      if (!pending || req.query.state !== pending.state || typeof req.query.code !== "string") {
        res.status(400).send("Sign-in failed: invalid or expired request. Go back and try again.");
        return;
      }
      const result = await msal.acquireTokenByCode({ code: req.query.code, scopes, redirectUri, codeVerifier: pending.verifier });
      const claims = result.idTokenClaims as { name?: string; preferred_username?: string; roles?: string[] };
      const operator: Operator = { name: claims.name ?? "unknown", username: claims.preferred_username ?? "unknown", roles: claims.roles ?? [] };
      // New session ID after sign-in: an ID planted before login cannot be reused (session fixation).
      req.session.regenerate((err) => {
        if (err) return next(err);
        req.session.operator = operator;
        res.redirect("/");
      });
    } catch (e) {
      next(e);
    }
  });

  routes.get("/auth/logout", (req, res) => {
    req.session.destroy(() => {
      res.redirect(`https://login.microsoftonline.com/${cfg.TENANT_ID}/oauth2/v2.0/logout?post_logout_redirect_uri=${encodeURIComponent(baseUrl)}`);
    });
  });

  return { routes, requireOperator: requireRole(cfg.OPERATOR_ROLE) };
}

/** Lets a request through only if the signed-in user holds the operator role. */
export function requireRole(role: string): AuthMiddleware {
  return (req, res, next) => {
    const op = req.session.operator;
    if (!op) {
      res.status(401).json({ error: "not_signed_in" });
      return;
    }
    if (!op.roles.includes(role)) {
      res.status(403).json({ error: "not_an_operator", message: `Your account (${op.username}) does not have the ${role} role.` });
      return;
    }
    next();
  };
}
